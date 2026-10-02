import { randomBytes } from 'crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import type { AuthOutcome, SignedInUser } from './authApi'
import { statusFailure } from './failures'

// Google sign-in for the desktop (#187), through the system browser and a loopback redirect (RFC 8252):
// listen on 127.0.0.1 at a random port, open the API's start page, wait for the API to redirect back
// with a one-time code and our random `state`, then trade the code for a session token. The token
// itself never passes through the browser. See apps/api/src/auth/desktopSignIn.ts for the server half.

export interface GoogleSignInOptions {
  apiUrl: string
  /** Opens a URL in the user's browser (Electron's shell.openExternal). */
  openExternal(url: string): Promise<void>
  /** Aborts the wait (the user cancelled in the app). */
  signal?: AbortSignal
  /** How long to wait for the browser. Default 5 minutes. */
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

function page(res: ServerResponse, status: number, title: string, text: string) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'"
  })
  res.end(
    `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
      `<body style="font:16px system-ui;margin:4rem auto;max-width:32rem;text-align:center">` +
      `<h1 style="font-size:1.4rem">${title}</h1><p>${text}</p></body>`
  )
}

export async function googleSignIn({
  apiUrl,
  openExternal,
  signal,
  timeoutMs = 5 * 60_000,
  fetchImpl = fetch
}: GoogleSignInOptions): Promise<AuthOutcome<{ token: string; user: SignedInUser }>> {
  const state = randomBytes(24).toString('base64url')

  let settle!: (result: { code: string } | { failed: 'cancelled' | 'failed' }) => void
  const callback = new Promise<{ code: string } | { failed: 'cancelled' | 'failed' }>((resolve) => (settle = resolve))

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    // Anything else knocking on the port (or a forged callback) is turned away; keep waiting.
    if (url.pathname !== '/callback' || url.searchParams.get('state') !== state) {
      return page(res, 400, 'Not found', 'Nothing here.')
    }
    const code = url.searchParams.get('code')
    if (code) {
      page(res, 200, 'Signed in to Ekagram', 'You can close this tab and go back to the app.')
      settle({ code })
    } else {
      page(res, 200, 'Sign-in cancelled', 'Nothing changed. You can close this tab.')
      settle({ failed: url.searchParams.get('error') === 'cancelled' ? 'cancelled' : 'failed' })
    }
  })

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const { port } = server.address() as AddressInfo
    await openExternal(
      `${apiUrl}/desktop-sign-in/start?${new URLSearchParams({ provider: 'google', port: String(port), state })}`
    )

    let timer: ReturnType<typeof setTimeout> | undefined
    const outcome = await Promise.race([
      callback,
      new Promise<{ failed: 'cancelled' }>((resolve) => {
        timer = setTimeout(() => resolve({ failed: 'cancelled' }), timeoutMs)
        signal?.addEventListener('abort', () => resolve({ failed: 'cancelled' }), { once: true })
      })
    ]).finally(() => clearTimeout(timer))
    if ('failed' in outcome) return { ok: false, reason: outcome.failed === 'cancelled' ? 'cancelled' : 'unavailable' }

    let res: Response
    try {
      res = await fetchImpl(`${apiUrl}/desktop-sign-in/exchange`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: outcome.code })
      })
    } catch {
      return { ok: false, reason: 'offline' }
    }
    if (!res.ok) return { ok: false, reason: statusFailure(res.status) }
    const { token, user } = (await res.json()) as { token: string; user: SignedInUser }
    return { ok: true, value: { token, user: { id: user.id, email: user.email, name: user.name } } }
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

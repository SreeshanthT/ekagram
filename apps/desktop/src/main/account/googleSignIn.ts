import { createHash, randomBytes } from 'crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import type { AuthOutcome, SignedInUser } from './authApi'
import { statusFailure } from './failures'

// Google sign-in for the desktop (#187), through the system browser and a loopback redirect (RFC 8252):
// listen on 127.0.0.1 at a random port, open the API's start page with a random `state` and the
// challenge of a secret verifier, wait for the API to redirect back with a one-time code and our
// state, then trade the code and the verifier for a session token. The token never passes through
// the browser, and the code is useless without the verifier, which never leaves this process.
// See apps/api/src/auth/desktopSignIn.ts for the server half.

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

type Outcome = { code: string } | { failed: 'cancelled' | 'failed' }

/** A small page for the browser tab; `then` runs once it has been sent. */
function page(res: ServerResponse, status: number, title: string, text: string, then?: () => void) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
    connection: 'close'
  })
  res.end(
    `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
      `<body style="font:16px system-ui;margin:4rem auto;max-width:32rem;text-align:center">` +
      `<h1 style="font-size:1.4rem">${title}</h1><p>${text}</p></body>`,
    then
  )
}

export async function googleSignIn({
  apiUrl,
  openExternal,
  signal,
  timeoutMs = 5 * 60_000,
  fetchImpl = fetch
}: GoogleSignInOptions): Promise<AuthOutcome<{ token: string; user: SignedInUser }>> {
  if (signal?.aborted) return { ok: false, reason: 'cancelled' }
  const state = randomBytes(24).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')

  let settle!: (outcome: Outcome) => void
  const outcome = new Promise<Outcome>((resolve) => (settle = resolve))
  // Listening for cancel from the start: a cancel during setup must not wait out the timeout.
  const onAbort = () => settle({ failed: 'cancelled' })
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => settle({ failed: 'cancelled' }), timeoutMs)

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    // Anything else knocking on the port (or a forged callback) is turned away; keep waiting.
    if (url.pathname !== '/callback' || url.searchParams.get('state') !== state) {
      return page(res, 400, 'Not found', 'Nothing here.')
    }
    const code = url.searchParams.get('code')
    if (code) {
      return page(res, 200, 'Signed in to Ekagram', 'You can close this tab and go back to the app.', () =>
        settle({ code })
      )
    }
    if (url.searchParams.get('error') === 'cancelled') {
      return page(res, 200, 'Sign-in cancelled', 'Nothing changed. You can close this tab.', () =>
        settle({ failed: 'cancelled' })
      )
    }
    page(res, 200, "Couldn't sign in", 'Something went wrong. Go back to the Ekagram app to try again.', () =>
      settle({ failed: 'failed' })
    )
  })

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    if (signal?.aborted) return { ok: false, reason: 'cancelled' }
    const { port } = server.address() as AddressInfo
    await openExternal(
      `${apiUrl}/desktop-sign-in/start?${new URLSearchParams({ provider: 'google', port: String(port), state, challenge })}`
    )

    const result = await outcome
    if ('failed' in result) return { ok: false, reason: result.failed === 'cancelled' ? 'cancelled' : 'unavailable' }

    let res: Response
    try {
      res = await fetchImpl(`${apiUrl}/desktop-sign-in/exchange`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: result.code, verifier })
      })
    } catch {
      return { ok: false, reason: 'offline' }
    }
    // A 400 here means the code expired (3 minutes) or was used: the sign-in has to start over.
    if (!res.ok) return { ok: false, reason: res.status === 400 ? 'cancelled' : statusFailure(res.status) }
    const { token, user } = (await res.json()) as { token: string; user: SignedInUser }
    return { ok: true, value: { token, user: { id: user.id, email: user.email, name: user.name } } }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    // Pages were sent with `connection: close`, and only after they finished; nothing is cut off.
    server.close()
    server.closeAllConnections()
  }
}

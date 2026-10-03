import { createServer, type IncomingMessage, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import type {
  AccountFailure,
  CalendarConnectOutcome,
  CalendarConnectResult,
  CalendarConnectStart,
  CalendarFinishResult
} from '@ekagram/contract'
import type { ApiOutcome } from './accountApi'

// Connecting Google Calendar from the desktop (#146), like Google sign-in (googleSignIn.ts): Google's
// consent page opens in the system browser, and its answer comes back through a loopback listener
// (RFC 8252) to this process, which finishes the connection with the account's own session. The
// server only accepts a finish from the account that started, so the code is useless to anyone else.

export interface CalendarConnectOptions {
  /** Asks the server for Google's consent page, to come back to `returnTo`. */
  start(returnTo: string): Promise<ApiOutcome<CalendarConnectStart>>
  finish(state: string, code: string): Promise<ApiOutcome<CalendarFinishResult>>
  /** Opens a URL in the user's browser (Electron's shell.openExternal). */
  openExternal(url: string): Promise<void>
  signal?: AbortSignal
  /** How long to wait for the browser. Default 10 minutes. */
  timeoutMs?: number
}

type Answer = { code: string } | { outcome: CalendarConnectOutcome }

const OUTCOMES = new Set<string>(['cancelled', 'expired', 'missing_permission', 'failed'])

/** Only web pages: a URL from the server goes to the OS's handler for its scheme, so anything else
 *  (file:, custom protocols) is refused. Plain http only for a stand-in Google on this machine. */
export function isConsentUrl(value: string): boolean {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  return url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))
}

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

export async function connectGoogleCalendar({
  start,
  finish,
  openExternal,
  signal,
  timeoutMs = 10 * 60_000
}: CalendarConnectOptions): Promise<CalendarConnectResult> {
  if (signal?.aborted) return { ok: true, outcome: 'cancelled' }
  let settle!: (answer: Answer) => void
  const answered = new Promise<Answer>((resolve) => (settle = resolve))
  const onAbort = () => settle({ outcome: 'cancelled' })
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => settle({ outcome: 'cancelled' }), timeoutMs)
  let state: string | null = null

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname !== '/calendar') return page(res, 404, 'Not found', 'Nothing here.')
    const outcome = url.searchParams.get('calendar')
    const code = url.searchParams.get('calendar_code')
    // Google's answer for this attempt (the state in the consent page we opened), or an outcome.
    if (code && state && url.searchParams.get('calendar_state') === state) {
      return page(
        res,
        200,
        'Back to Ekagram',
        'You can close this tab: Ekagram is finishing connecting your calendar.',
        () => settle({ code })
      )
    }
    if (outcome && OUTCOMES.has(outcome)) {
      return page(res, 200, 'Google Calendar wasn’t connected', 'You can close this tab and go back to Ekagram.', () =>
        settle({ outcome: outcome as CalendarConnectOutcome })
      )
    }
    page(res, 400, 'Not found', 'Nothing here.')
  })

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const { port } = server.address() as AddressInfo
    const started = await start(`http://127.0.0.1:${port}/calendar`)
    if (!started.ok) return started
    if (!isConsentUrl(started.value.url)) return { ok: false, reason: 'unavailable' }
    state = new URL(started.value.url).searchParams.get('state')
    if (signal?.aborted) return { ok: true, outcome: 'cancelled' }
    await openExternal(started.value.url)

    const answer = await answered
    if ('outcome' in answer) return { ok: true, outcome: answer.outcome }
    const finished = await finish(state!, answer.code)
    return finished.ok ? { ok: true, outcome: finished.value.outcome } : finished
  } catch {
    return { ok: false, reason: 'unavailable' satisfies AccountFailure }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    server.close()
    server.closeAllConnections()
  }
}

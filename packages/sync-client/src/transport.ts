import type { ApiClient, ApiErrorBody } from '@ekagram/api-client'
import type { SyncMutation, SyncPullResult, SyncPushResult } from '@ekagram/contract'

/** What a request to the sync API came to. */
export type TransportResult<T> =
  | { ok: true; data: T }
  /** No answer: offline, DNS, connection reset, timeout. */
  | { ok: false; kind: 'network' }
  | { ok: false; kind: 'http'; status: number; error?: ApiErrorBody; retryAfterMs?: number }

/** What the server's live stream says (#245): it's open, something changed, it's still there, or it's
 *  closing and asks the device back after `inMs`. Notices carry no data. */
export type LiveEvent = { type: 'ready' } | { type: 'changed' } | { type: 'ping' } | { type: 'reconnect'; inMs: number }

/** How the engine reaches the server; HTTP in apps, anything in tests. */
export interface SyncTransport {
  push(mutations: SyncMutation[]): Promise<TransportResult<SyncPushResult>>
  pull(since: string, limit: number): Promise<TransportResult<SyncPullResult>>
  /** Opens the live stream (GET /sync/events), if the transport has one; it ends when the server
   *  closes it, the connection drops, or `signal` aborts. */
  listen?(signal: AbortSignal): Promise<TransportResult<AsyncIterable<LiveEvent>>>
}

/** The live stream's Server-Sent Events, comments (pings) included, as LiveEvents. */
export async function* readLiveEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<LiveEvent> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      buffer += decoder.decode(value, { stream: true })
      // A CR at the end may be half of a CRLF still to come: it waits for the next read.
      const held = buffer.endsWith('\r')
      if (held) buffer = buffer.slice(0, -1)
      buffer = buffer.replace(/\r\n?/g, '\n') + (held ? '\r' : '')
      let end: number
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const event = /^event: ?(.*)$/m.exec(block)?.[1]
        if (event === 'ready' || event === 'changed') yield { type: event }
        else if (event === 'reconnect') {
          let inMs = 0
          try {
            inMs = Math.max(0, Number(JSON.parse(/^data: ?(.*)$/m.exec(block)?.[1] ?? '{}').inMs) || 0)
          } catch {
            // A malformed delay: come back at once (with the engine's own jitter).
          }
          yield { type: 'reconnect', inMs }
        } else if (block.startsWith(':')) yield { type: 'ping' }
      }
    }
  } finally {
    reader.releaseLock()
  }
}

/** Retry-After in milliseconds: seconds or an HTTP date. */
export function parseRetryAfter(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined
  const seconds = Number(header)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const date = Date.parse(header)
  return Number.isNaN(date) ? undefined : Math.max(0, date - now)
}

async function request<T>(
  call: () => Promise<{ data?: T; error?: unknown; response: Response }>
): Promise<TransportResult<T>> {
  let result: Awaited<ReturnType<typeof call>>
  try {
    result = await call()
  } catch {
    return { ok: false, kind: 'network' }
  }
  const { data, error, response } = result
  if (response.ok && data !== undefined) return { ok: true, data }
  return {
    ok: false,
    kind: 'http',
    status: response.status,
    error: error as ApiErrorBody | undefined,
    retryAfterMs: parseRetryAfter(response.headers.get('retry-after'))
  }
}

/** The sync endpoints over HTTP, through the typed API client (which carries the auth). */
export function createHttpTransport(api: ApiClient): SyncTransport {
  return {
    push: (mutations) => request(() => api.POST('/sync/push', { body: { mutations } })),
    pull: (since, limit) => request(() => api.GET('/sync/pull', { params: { query: { since, limit } } })),
    listen: async (signal) => {
      const result = await request(() => api.GET('/sync/events', { parseAs: 'stream', signal }))
      if (!result.ok) return result
      const body = result.data as unknown as ReadableStream<Uint8Array> | null
      return body ? { ok: true, data: readLiveEvents(body) } : { ok: false, kind: 'network' }
    }
  }
}

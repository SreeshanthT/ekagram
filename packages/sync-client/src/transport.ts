import type { ApiClient, ApiErrorBody } from '@ekagram/api-client'
import type { SyncMutation, SyncPullResult, SyncPushResult } from '@ekagram/contract'

/** What a request to the sync API came to. */
export type TransportResult<T> =
  | { ok: true; data: T }
  /** No answer: offline, DNS, connection reset, timeout. */
  | { ok: false; kind: 'network' }
  | { ok: false; kind: 'http'; status: number; error?: ApiErrorBody; retryAfterMs?: number }

/** How the engine reaches the server; HTTP in apps, anything in tests. */
export interface SyncTransport {
  push(mutations: SyncMutation[]): Promise<TransportResult<SyncPushResult>>
  pull(since: string, limit: number): Promise<TransportResult<SyncPullResult>>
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
    pull: (since, limit) => request(() => api.GET('/sync/pull', { params: { query: { since, limit } } }))
  }
}

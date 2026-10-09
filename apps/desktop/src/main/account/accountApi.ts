import { createApiClient } from '@ekagram/api-client'
import type {
  Account,
  AccountDeletion,
  AccountExport,
  AccountFailure,
  AiChat,
  AiChatSubject,
  AiStatus,
  CalendarConnection,
  CalendarConnectStart,
  CalendarFinishResult,
  DeviceSession,
  Entitlements
} from '@ekagram/contract'
import { runAiFeature } from '@ekagram/contract/ai-stream'
import { statusFailure } from './failures'

// The signed-in account's own endpoints (#122), called from the main process with the session's
// bearer token: profile, plan and limits, data export, devices, deletion.

export type ApiOutcome<T> = { ok: true; value: T } | { ok: false; reason: AccountFailure }

async function call<T>(
  request: () => Promise<{ data?: unknown; response: Response }>,
  { alsoOk = [] as number[] } = {}
): Promise<ApiOutcome<T>> {
  try {
    const { data, response } = await request()
    if (response.ok || alsoOk.includes(response.status)) return { ok: true, value: data as T }
    // Here a 401 means the session is gone (expired, or signed out from another device).
    return { ok: false, reason: response.status === 401 ? 'session_expired' : statusFailure(response.status) }
  } catch {
    return { ok: false, reason: 'offline' }
  }
}

export function createAccountApi(apiUrl: string, token: string, fetchImpl: typeof fetch = fetch) {
  const api = createApiClient({ baseUrl: apiUrl, token, fetch: fetchImpl })
  return {
    getMe: () => call<Account>(() => api.GET('/me')),
    getEntitlements: () => call<Entitlements>(() => api.GET('/me/entitlements')),
    exportData: () => call<AccountExport>(() => api.GET('/me/export')),
    listDevices: () => call<DeviceSession[]>(() => api.GET('/me/sessions')),
    // Already gone (expired, or signed out elsewhere) is what was asked for.
    revokeDevice: (id: string) =>
      call<null>(() => api.DELETE('/me/sessions/{id}', { params: { path: { id } } }), { alsoOk: [404] }),
    requestDeletion: () => call<AccountDeletion>(() => api.POST('/me/deletion')),
    getCalendar: () => call<CalendarConnection>(() => api.GET('/calendar/google')),
    getAiStatus: () => call<AiStatus>(() => api.GET('/ai/status')),
    giveAiConsent: (version: number, providers: string[]) =>
      call<null>(() => api.POST('/ai/consent', { body: { version: version as never, providers } })),
    withdrawAiConsent: () => call<null>(() => api.DELETE('/ai/consent')),
    getAiChat: (subject: AiChatSubject) =>
      call<AiChat>(() => api.GET('/ai/chats/{kind}/{id}', { params: { path: subject } })),
    clearAllAiChats: () => call<null>(() => api.DELETE('/ai/chats')),
    clearAiChat: (subject: AiChatSubject) =>
      call<null>(() => api.DELETE('/ai/chats/{kind}/{id}', { params: { path: subject } })),
    runAi: (feature: string, input: unknown, onDelta: (text: string) => void, signal: AbortSignal) =>
      runAiFeature({ apiUrl, token, fetch: fetchImpl, feature, input, onDelta, signal }),
    connectCalendar: (returnTo: string) =>
      call<CalendarConnectStart>(() => api.POST('/calendar/google/connect', { body: { returnTo } })),
    finishCalendar: (state: string, code: string) =>
      call<CalendarFinishResult>(() => api.POST('/calendar/google/finish', { body: { state, code } })),
    disconnectCalendar: () => call<null>(() => api.DELETE('/calendar/google')),
    syncCalendar: () => call<null>(() => api.POST('/calendar/google/sync')),
    cancelDeletion: () => call<null>(() => api.DELETE('/me/deletion'))
  }
}

export type AccountApi = ReturnType<typeof createAccountApi>

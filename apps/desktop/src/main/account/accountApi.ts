import { createApiClient } from '@ekagram/api-client'
import type { Account, AccountDeletion, AccountExport, AccountFailure, DeviceSession } from '@ekagram/contract'

// The signed-in account's own endpoints (#122), called from the main process with the session's
// bearer token: profile, data export, devices, deletion.

export type ApiOutcome<T> = { ok: true; value: T } | { ok: false; reason: AccountFailure }

async function call<T>(request: () => Promise<{ data?: T; response: Response }>): Promise<ApiOutcome<T>> {
  try {
    const { data, response } = await request()
    if (response.ok) return { ok: true, value: data as T }
    return { ok: false, reason: response.status === 429 ? 'rate_limited' : 'unavailable' }
  } catch {
    return { ok: false, reason: 'offline' }
  }
}

export function createAccountApi(apiUrl: string, token: string, fetchImpl: typeof fetch = fetch) {
  const api = createApiClient({ baseUrl: apiUrl, token, fetch: fetchImpl })
  return {
    getMe: () => call<Account>(() => api.GET('/me')),
    exportData: () => call<AccountExport>(() => api.GET('/me/export')),
    listDevices: () => call<DeviceSession[]>(() => api.GET('/me/sessions')),
    revokeDevice: (id: string) =>
      call<null>(() => api.DELETE('/me/sessions/{id}', { params: { path: { id } } }) as never),
    requestDeletion: () => call<AccountDeletion>(() => api.POST('/me/deletion')),
    cancelDeletion: () => call<null>(() => api.DELETE('/me/deletion') as never)
  }
}

export type AccountApi = ReturnType<typeof createAccountApi>

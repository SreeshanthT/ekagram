import createClient, { type ClientOptions } from 'openapi-fetch'
import type { operations, paths } from './schema'

export type { operations, paths }

/** The error envelope every non-2xx API response carries (the same on every operation). */
export type ApiErrorBody = operations['getMe']['responses']['4XX']['content']['application/json']

export interface ApiClientOptions extends Omit<ClientOptions, 'baseUrl'> {
  /** Where the API is served, e.g. https://api.ekagram.app */
  baseUrl: string
  /** A bearer token (desktop, Android); browsers rely on the session cookie instead. */
  token?: string
}

/**
 * A fully typed client for the Ekagram API: paths, parameters, bodies and responses all come from
 * the OpenAPI document (regenerate with `npm run generate -w @ekagram/api-client` after it changes).
 *
 *   const api = createApiClient({ baseUrl, credentials: 'include' })
 *   const { data, error } = await api.GET('/tasks/{id}', { params: { path: { id } } })
 */
export function createApiClient({ token, headers, ...options }: ApiClientOptions) {
  // Merge through Headers so every accepted form (plain object, Headers, [name, value] pairs) keeps
  // its entries; an explicit authorization header wins over `token`.
  const merged = new Headers(headers as ConstructorParameters<typeof Headers>[0])
  if (token && !merged.has('authorization')) merged.set('authorization', `Bearer ${token}`)
  return createClient<paths>({ ...options, headers: merged })
}

export type ApiClient = ReturnType<typeof createApiClient>

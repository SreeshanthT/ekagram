// Calls to the API from the admin dashboard (#153): cookie sessions, JSON, and step-up. A sensitive
// action the API refuses with step_up_required asks the admin for their password (the prompt the app
// registers), confirms it, and tries once more.

/** What a failed call came to: the API's error code, or `offline` when there was no answer. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** The error's code-specific details, if any (e.g. `{ reason }`). */
    readonly details?: unknown
  ) {
    super(message)
  }
}

/** Asks the admin to confirm their password; true once they have (false if they gave up). */
export type StepUpPrompt = () => Promise<boolean>

export interface AdminApi {
  get<T>(path: string): Promise<T>
  send<T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T>
  /** The step-up prompt to use when an action needs one (the dialog registers itself). */
  onStepUp(prompt: StepUpPrompt | null): void
}

export function createAdminApi(baseUrl: string, fetchImpl: typeof fetch = (...a) => fetch(...a)): AdminApi {
  let prompt: StepUpPrompt | null = null
  /** The prompt being shown: every request refused meanwhile waits on the same answer. */
  let asking: Promise<boolean> | null = null
  const stepUp = () => {
    asking ??= prompt!().finally(() => {
      asking = null
    })
    return asking
  }

  const request = async (method: string, path: string, body?: unknown): Promise<Response> => {
    try {
      return await fetchImpl(`${baseUrl}${path}`, {
        method,
        credentials: 'include',
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      })
    } catch {
      throw new ApiError(0, 'offline', 'Can’t reach the Ekagram API')
    }
  }

  const read = async <T>(res: Response): Promise<T> => {
    const text = await res.text()
    let json: unknown = null
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      // Not the API answering (a proxy's error page, say).
      throw new ApiError(res.status, 'unavailable', `The API answered ${res.status} with something unexpected`)
    }
    if (res.ok) return json as T
    const error = (json as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error
    throw new ApiError(
      res.status,
      error?.code ?? 'unavailable',
      error?.message ?? `The API answered ${res.status}`,
      error?.details
    )
  }

  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await request(method, path, body)
    if (res.status === 403 && prompt) {
      const refusal = res.clone()
      const code = ((await refusal.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code
      if (code === 'step_up_required' && (await stepUp())) return read<T>(await request(method, path, body))
    }
    return read<T>(res)
  }

  return {
    get: (path) => call('GET', path),
    send: (method, path, body) => call(method, path, body),
    onStepUp: (next) => {
      prompt = next
    }
  }
}

export const API_URL: string = import.meta.env.VITE_API_URL ?? 'http://localhost:3000'
export const api = createAdminApi(API_URL)

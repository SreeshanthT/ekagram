import type { AccountFailure, SignInInput, SignUpInput } from '@ekagram/contract'
import { statusFailure } from './failures'

// The account endpoints the desktop calls from its main process (Better Auth under /auth). No cookies:
// the bearer token from sign-in is the session (ADR 0003).
//
// Node's fetch always sends `Sec-Fetch-Mode: cors` (and scripts can't remove it), which makes Better
// Auth treat the request like a browser's and require an Origin it trusts. The desktop is a
// first-party client, so it identifies itself with the API's own origin, which the API trusts by
// definition.

export interface SignedInUser {
  id: string
  email: string
  name: string
}

export type AuthOutcome<T> = { ok: true; value: T } | { ok: false; reason: AccountFailure }

type Fetch = typeof fetch

/** Better Auth's error codes mapped to what the UI explains; the rest by status. */
function failureOf(status: number, code: string | undefined): AccountFailure {
  if (code === 'EMAIL_NOT_VERIFIED') return 'email_not_verified'
  if (code === 'USER_ALREADY_EXISTS' || code === 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL') return 'email_taken'
  // On sign-in, a 401 means the email and password don't match.
  if (status === 401 || code === 'INVALID_EMAIL_OR_PASSWORD') return 'invalid_credentials'
  return statusFailure(status)
}

async function post(fetchImpl: Fetch, url: string, body: unknown, token?: string) {
  return fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: new URL(url).origin,
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify(body)
  })
}

async function errorCode(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as { code?: unknown }
    return typeof body.code === 'string' ? body.code : undefined
  } catch {
    return undefined
  }
}

export function createAuthApi(apiUrl: string, fetchImpl: Fetch = fetch) {
  return {
    async signIn(input: SignInInput): Promise<AuthOutcome<{ token: string; user: SignedInUser }>> {
      let res: Response
      try {
        res = await post(fetchImpl, `${apiUrl}/auth/sign-in/email`, input)
      } catch {
        return { ok: false, reason: 'offline' }
      }
      if (!res.ok) return { ok: false, reason: failureOf(res.status, await errorCode(res)) }
      const body = (await res.json()) as { token?: string; user?: SignedInUser }
      // The bearer plugin hands the (signed) token over in this header.
      const token = res.headers.get('set-auth-token') ?? body.token
      if (!token || !body.user) return { ok: false, reason: 'unavailable' }
      const { id, email, name } = body.user
      return { ok: true, value: { token, user: { id, email, name } } }
    },

    async signUp(input: SignUpInput): Promise<AuthOutcome<null>> {
      let res: Response
      try {
        res = await post(fetchImpl, `${apiUrl}/auth/sign-up/email`, input)
      } catch {
        return { ok: false, reason: 'offline' }
      }
      if (!res.ok) return { ok: false, reason: failureOf(res.status, await errorCode(res)) }
      return { ok: true, value: null }
    },

    /** Ends the session on the server. Best effort: signing out locally never depends on it. */
    async signOut(token: string): Promise<void> {
      try {
        await post(fetchImpl, `${apiUrl}/auth/sign-out`, {}, token)
      } catch {
        // Offline: the session simply expires on the server.
      }
    }
  }
}

export type AuthApi = ReturnType<typeof createAuthApi>

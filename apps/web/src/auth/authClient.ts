import type { AccountFailure } from '@ekagram/contract'

// The account endpoints (Better Auth, under /auth on the API) as the browser calls them. The session
// is an HttpOnly cookie the API sets, sent along on every request (credentials: 'include'); this code
// never sees a token. Email links come back to this app's own pages (/verified, /reset-password).

export interface SessionUser {
  id: string
  email: string
  name: string
  emailVerified: boolean
}

export type AuthResult<T = null> = { ok: true; value: T } | { ok: false; reason: AccountFailure }

/** Better Auth's error codes mapped to what the UI explains; the rest by status (as on the desktop). */
export function failureOf(status: number, code: string | undefined): AccountFailure {
  if (code === 'EMAIL_NOT_VERIFIED') return 'email_not_verified'
  if (code === 'USER_ALREADY_EXISTS' || code === 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL') return 'email_taken'
  if (code === 'INVALID_TOKEN') return 'invalid_input'
  // On sign-in, a 401 means the email and password don't match.
  if (status === 401 || code === 'INVALID_EMAIL_OR_PASSWORD') return 'invalid_credentials'
  if (status === 429) return 'rate_limited'
  if (status === 400 || status === 422) return 'invalid_input'
  return 'unavailable'
}

export function createAuthClient(apiUrl: string, origin: string, fetchImpl: typeof fetch = fetch) {
  async function call<T>(path: string, init: RequestInit = {}): Promise<AuthResult<T>> {
    let res: Response
    try {
      res = await fetchImpl(`${apiUrl}/auth${path}`, {
        ...init,
        credentials: 'include',
        headers: init.body ? { 'content-type': 'application/json' } : undefined
      })
    } catch {
      return { ok: false, reason: 'offline' }
    }
    const body = (await res.json().catch(() => null)) as unknown
    if (!res.ok) {
      const code = (body as { code?: unknown } | null)?.code
      return { ok: false, reason: failureOf(res.status, typeof code === 'string' ? code : undefined) }
    }
    return { ok: true, value: body as T }
  }
  const post = <T>(path: string, body: unknown) => call<T>(path, { method: 'POST', body: JSON.stringify(body) })

  return {
    /** The signed-in user, or null. */
    async getSession(): Promise<AuthResult<SessionUser | null>> {
      const result = await call<{ user?: SessionUser } | null>('/get-session')
      if (!result.ok) return result
      const user = result.value?.user
      return {
        ok: true,
        value: user ? { id: user.id, email: user.email, name: user.name, emailVerified: user.emailVerified } : null
      }
    },

    async signIn(email: string, password: string): Promise<AuthResult> {
      const result = await post('/sign-in/email', { email, password })
      return result.ok ? { ok: true, value: null } : result
    },

    /** Creates the account and emails a confirmation link that returns to /verified. */
    async signUp(name: string, email: string, password: string): Promise<AuthResult> {
      const result = await post('/sign-up/email', { name, email, password, callbackURL: `${origin}/verified` })
      return result.ok ? { ok: true, value: null } : result
    },

    async resendVerification(email: string): Promise<AuthResult> {
      const result = await post('/send-verification-email', { email, callbackURL: `${origin}/verified` })
      return result.ok ? { ok: true, value: null } : result
    },

    async signOut(): Promise<AuthResult> {
      const result = await post('/sign-out', {})
      return result.ok ? { ok: true, value: null } : result
    },

    /** Emails a reset link (only if the address has an account; the answer is the same either way). */
    async requestPasswordReset(email: string): Promise<AuthResult> {
      const result = await post('/request-password-reset', { email, redirectTo: `${origin}/reset-password` })
      return result.ok ? { ok: true, value: null } : result
    },

    /** Sets a new password with the token from the reset link; every session is signed out. */
    async resetPassword(token: string, newPassword: string): Promise<AuthResult> {
      const result = await post('/reset-password', { token, newPassword })
      return result.ok ? { ok: true, value: null } : result
    }
  }
}

export type AuthClient = ReturnType<typeof createAuthClient>

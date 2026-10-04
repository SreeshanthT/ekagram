import type { AccountFailure } from '@ekagram/contract'
import { authFailure } from '@ekagram/contract/auth'

// The account endpoints (Better Auth, under /auth on the API) as the browser calls them. The session
// is an HttpOnly cookie the API sets, sent along on every request (credentials: 'include'); this code
// never sees a token. Email links come back to this app's own pages (/verified, /reset-password).

export interface SessionUser {
  id: string
  email: string
  name: string
  emailVerified: boolean
}

/** A failure keeps Better Auth's own `code` (e.g. INVALID_TOKEN) for pages that need the detail. */
export type AuthResult<T = null> = { ok: true; value: T } | { ok: false; reason: AccountFailure; code?: string }

/** How long an account request may take before it counts as offline. */
const REQUEST_TIMEOUT_MS = 10_000

export function createAuthClient(apiUrl: string, origin: string, fetchImpl: typeof fetch = fetch) {
  /** A request to the API: the account endpoints (Better Auth, under /auth) unless `base` says otherwise. */
  async function call<T>(path: string, init: RequestInit = {}, base = '/auth'): Promise<AuthResult<T>> {
    let res: Response
    try {
      res = await fetchImpl(`${apiUrl}${base}${path}`, {
        ...init,
        credentials: 'include',
        headers: init.body ? { 'content-type': 'application/json' } : undefined,
        // A connection that hangs counts as offline after a while, rather than leaving the page waiting.
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
    } catch {
      return { ok: false, reason: 'offline' }
    }
    const text = await res.text().catch(() => '')
    let body: unknown = null
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      // Not the API answering (a captive portal's or proxy's page): as good as unreachable, and never
      // to be read as "nobody is signed in".
      return { ok: false, reason: res.ok ? 'unavailable' : authFailure(res.status, undefined) }
    }
    if (!res.ok) {
      const raw = (body as { code?: unknown } | null)?.code
      const code = typeof raw === 'string' ? raw : undefined
      return { ok: false, reason: authFailure(res.status, code), code }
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

    /** Which sign-in methods besides email the server offers (Google needs it configured). */
    async providers(): Promise<{ google: boolean }> {
      // Shared with the desktop app's browser sign-in, hence its path.
      const result = await call<{ google?: unknown } | null>('/providers', {}, '/desktop-sign-in')
      return { google: result.ok && result.value?.google === true }
    },

    /** Google's sign-in page, to go to: Google returns to the API, which signs this browser in and comes
     *  back to the app (or to the sign-in page with ?error= if it didn't work out). */
    async signInWithGoogle(from: '/sign-in' | '/sign-up' = '/sign-in'): Promise<AuthResult<{ url: string }>> {
      const result = await post<{ url?: unknown }>('/sign-in/social', {
        provider: 'google',
        callbackURL: `${origin}/`,
        errorCallbackURL: `${origin}${from}`
      })
      if (!result.ok) return result
      const url = result.value?.url
      return typeof url === 'string' && /^https?:\/\//.test(url)
        ? { ok: true, value: { url } }
        : { ok: false, reason: 'unavailable' }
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

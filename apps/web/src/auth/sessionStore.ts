import { create } from 'zustand'
import type { AccountFailure } from '@ekagram/contract'
import type { AuthClient, AuthResult, SessionUser } from './authClient'

/** Where the last answer about the session is kept (localStorage in the browser). */
export interface SessionMemory {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/**
 * Who was signed in when the server last said (or null: nobody), kept so the app opens offline, or on a
 * connection that hangs (#128). The session itself is the API's cookie; this only decides which data to
 * show until the server answers. Cleared as soon as the server says nobody is signed in.
 */
const LAST_SESSION_KEY = 'ekagram.lastSession'

export interface SessionState {
  /** Undefined until known (from the server, or remembered); null when signed out. */
  user: SessionUser | null | undefined
  /** Why the last session check failed (cleared by the next one that works). */
  problem: AccountFailure | null
  /** Asks the server who's signed in. A failure never signs anyone out: it keeps what was known. */
  refresh: () => Promise<AuthResult<SessionUser | null>>
  /** Ends the session on the server; the page shows signed out only once the server agrees. */
  signOut: () => Promise<AuthResult>
  /** The server ended the session (a password reset signs out everywhere, or a sign-out elsewhere). */
  forget: () => void
  /** Stops remembering who was signed in, without changing what the page shows yet (a sign-out still
   *  tidying up: a reopened browser must not come back as that account meanwhile). */
  stopRemembering: () => void
}

export function createSessionStore(auth: AuthClient, memory: SessionMemory | null) {
  const remembered = (): SessionUser | null | undefined => {
    try {
      const raw = memory?.getItem(LAST_SESSION_KEY) ?? null
      return raw === null ? undefined : (JSON.parse(raw) as { user: SessionUser | null }).user
    } catch {
      return undefined
    }
  }
  const remember = (user: SessionUser | null) => {
    try {
      memory?.setItem(LAST_SESSION_KEY, JSON.stringify({ user }))
    } catch {
      // Storage unavailable: the app just won't open offline.
    }
  }

  return create<SessionState>((set) => ({
    // Start from what the browser remembers, if anything: the app opens at once (offline too), and the
    // server's answer corrects it.
    user: remembered(),
    problem: null,

    refresh: async () => {
      const result = await auth.getSession()
      if (result.ok) {
        remember(result.value)
        set({ user: result.value, problem: null })
      } else {
        set({ problem: result.reason })
      }
      return result
    },

    signOut: async () => {
      const result = await auth.signOut()
      // 401: the session was already gone (expired, or signed out elsewhere).
      if (result.ok || result.reason === 'invalid_credentials') {
        remember(null)
        set({ user: null })
        return { ok: true, value: null }
      }
      return result
    },

    forget: () => {
      remember(null)
      set({ user: null })
    },

    stopRemembering: () => remember(null)
  }))
}

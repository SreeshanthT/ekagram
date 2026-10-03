import { create } from 'zustand'
import type { AccountFailure } from '@ekagram/contract'
import { API_URL } from '../config'
import { createAuthClient, type AuthResult, type SessionUser } from './authClient'

export const auth = createAuthClient(API_URL, window.location.origin)

/**
 * Who was signed in when the server last said (or null: nobody), kept so the app opens offline (#128).
 * The session itself is the API's cookie; this only decides which data to show until the server answers.
 */
const LAST_SESSION_KEY = 'ekagram.lastSession'
const remembered = (): SessionUser | null | undefined => {
  try {
    const raw = localStorage.getItem(LAST_SESSION_KEY)
    return raw === null ? undefined : (JSON.parse(raw) as { user: SessionUser | null }).user
  } catch {
    return undefined
  }
}
const remember = (user: SessionUser | null) => {
  try {
    localStorage.setItem(LAST_SESSION_KEY, JSON.stringify({ user }))
  } catch {
    // Storage unavailable: the app just won't open offline.
  }
}

interface SessionStore {
  /** Undefined until known (from the server, or remembered for offline); null when signed out. */
  user: SessionUser | null | undefined
  /** Why the last session check failed (cleared by the next one that works). */
  problem: AccountFailure | null
  /** Asks the server who's signed in. A failure never signs anyone out: it keeps what was known, or
   *  what this browser remembers from the last answer. */
  refresh: () => Promise<AuthResult<SessionUser | null>>
  /** Ends the session on the server; the page shows signed out only once the server agrees. */
  signOut: () => Promise<AuthResult>
  /** The server ended the session itself (a password reset signs out everywhere). */
  forget: () => void
}

export const useSession = create<SessionStore>((set, get) => ({
  user: undefined,
  problem: null,

  refresh: async () => {
    const result = await auth.getSession()
    if (result.ok) {
      remember(result.value)
      set({ user: result.value, problem: null })
    } else {
      set({ problem: result.reason, user: get().user === undefined ? remembered() : get().user })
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
  }
}))

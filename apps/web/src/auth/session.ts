import { create } from 'zustand'
import type { AccountFailure } from '@ekagram/contract'
import { API_URL } from '../config'
import { createAuthClient, type AuthResult, type SessionUser } from './authClient'

export const auth = createAuthClient(API_URL, window.location.origin)

interface SessionStore {
  /** Undefined until the server has answered once; null when signed out. */
  user: SessionUser | null | undefined
  /** Why the last session check failed (cleared by the next one that works). */
  problem: AccountFailure | null
  /** Asks the server who's signed in. A failure never signs anyone out: it keeps what was known. */
  refresh: () => Promise<AuthResult<SessionUser | null>>
  /** Ends the session on the server; the page shows signed out only once the server agrees. */
  signOut: () => Promise<AuthResult>
  /** The server ended the session itself (a password reset signs out everywhere). */
  forget: () => void
}

export const useSession = create<SessionStore>((set) => ({
  user: undefined,
  problem: null,

  refresh: async () => {
    const result = await auth.getSession()
    if (result.ok) set({ user: result.value, problem: null })
    else set({ problem: result.reason })
    return result
  },

  signOut: async () => {
    const result = await auth.signOut()
    // 401: the session was already gone (expired, or signed out elsewhere).
    if (result.ok || result.reason === 'invalid_credentials') {
      set({ user: null })
      return { ok: true, value: null }
    }
    return result
  },

  forget: () => set({ user: null })
}))

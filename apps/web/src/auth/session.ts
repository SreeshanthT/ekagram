import { create } from 'zustand'
import { API_URL } from '../config'
import { createAuthClient, type SessionUser } from './authClient'

export const auth = createAuthClient(API_URL, window.location.origin)

interface SessionStore {
  /** Undefined until the first check; null when signed out. */
  user: SessionUser | null | undefined
  /** The server couldn't be reached on the last check. */
  offline: boolean
  /** Asks the server who's signed in (after loading, signing in, or confirming an email). */
  refresh: () => Promise<void>
  signOut: () => Promise<void>
}

export const useSession = create<SessionStore>((set) => ({
  user: undefined,
  offline: false,

  refresh: async () => {
    const result = await auth.getSession()
    if (result.ok) set({ user: result.value, offline: false })
    // Unreachable: keep what we knew (nothing, on a first load) and say so.
    else set((s) => ({ user: s.user ?? null, offline: true }))
  },

  signOut: async () => {
    await auth.signOut()
    set({ user: null })
  }
}))

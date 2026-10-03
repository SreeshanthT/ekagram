import { API_URL } from '../config'
import { createAuthClient } from './authClient'
import { createSessionStore, type SessionMemory } from './sessionStore'

export const auth = createAuthClient(API_URL, window.location.origin)

const memory = (): SessionMemory | null => {
  try {
    return window.localStorage
  } catch {
    return null // storage blocked (some private windows)
  }
}

/** The signed-in user (cookie session) and how it's checked; see sessionStore.ts. */
export const useSession = createSessionStore(auth, memory())

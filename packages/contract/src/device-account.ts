import { z } from 'zod'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from './constants'

// An app's own account state (signed in or not, and how sync is doing), as its platform layer
// reports it to the UI. Not an API shape: the desktop app keeps it in its main process.

/** Mirrors @ekagram/sync-client's SyncState. */
export type DeviceSyncState = 'idle' | 'syncing' | 'offline' | 'error' | 'unauthorized' | 'stopped'

export interface DeviceSyncStatus {
  state: DeviceSyncState
  /** Local changes not yet on the server. */
  pending: number
  lastSyncedAt: string | null
  error: string | null
}

export interface AccountStatus {
  /** Null in local mode (signed out). */
  user: { id: string; email: string; name: string } | null
  /** Null in local mode. */
  sync: DeviceSyncStatus | null
}

/** Why signing in or up failed, for the UI to explain. */
export type AccountFailure =
  | 'invalid_credentials'
  | 'email_not_verified'
  | 'email_taken'
  /** This device holds another account's synced data (it must not be mixed into this one). */
  | 'other_account'
  | 'invalid_input'
  | 'offline'
  | 'rate_limited'
  | 'unavailable'

export type AccountResult = { ok: true } | { ok: false; reason: AccountFailure }

/** Signing up sends a verification email; the user signs in after confirming it. */
export type SignUpResult = { ok: true; verificationSent: true } | { ok: false; reason: AccountFailure }

export const signInInputSchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH)
})
export type SignInInput = z.infer<typeof signInInputSchema>

export const signUpInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.email(),
  password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH)
})
export type SignUpInput = z.infer<typeof signUpInputSchema>

import { z } from 'zod'
import type { DeviceSession } from './account'
import type { Entitlements } from './entitlements'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from './constants'

// An app's own account state (signed in or not, and how sync is doing), as its platform layer
// reports it to the UI. Not an API shape: the desktop app keeps it in its main process.

/** Mirrors @ekagram/sync-client's SyncState. */
export type DeviceSyncState = 'idle' | 'syncing' | 'offline' | 'error' | 'unauthorized' | 'deviceLimit' | 'stopped'

export interface DeviceSyncStatus {
  state: DeviceSyncState
  /** Local changes not yet on the server. */
  pending: number
  lastSyncedAt: string | null
  error: string | null
  /** The first upload after signing in, while it runs: how much there was and how much is left. */
  upload: { total: number; remaining: number } | null
}

export interface AccountStatus {
  /** Null in local mode (signed out). */
  user: {
    id: string
    email: string
    name: string
    /** Set while the account is scheduled for deletion: when it will be erased. */
    deletionScheduledFor: string | null
  } | null
  /** Null in local mode. */
  sync: DeviceSyncStatus | null
  /** Signed in on the server but waiting for the user's decision about this device's data. */
  choice: SignInChoice | null
  /** Null in local mode (which has no limits). */
  plan: DevicePlanStatus | null
}

/** The account's plan as this device knows it (#119). */
export interface DevicePlanStatus {
  /** As last fetched from the server; null until the first answer. */
  entitlements: Entitlements | null
  /** Records on this device the server refused for a plan limit: kept here, and uploaded once there's
   *  room (a limit raised, an upgrade, or something deleted). */
  held: number
  /** Records held back for the first time since signing in; only grows, so the UI can announce each
   *  increase once (a record queued again and refused again isn't counted twice). */
  newlyHeld: number
}

/** Why signing in or up failed, for the UI to explain. */
export type AccountFailure =
  | 'invalid_credentials'
  | 'email_not_verified'
  | 'email_taken'
  /** The safety backup before changing this device's data couldn't be written; nothing changed. */
  | 'backup_failed'
  /** The session expired or was signed out elsewhere: sign in again. */
  | 'session_expired'
  /** A file couldn't be written where the user chose (permissions, disk full, file in use). */
  | 'save_failed'
  /** Browser sign-in was cancelled, or took too long. */
  | 'cancelled'
  | 'invalid_input'
  | 'offline'
  | 'rate_limited'
  | 'unavailable'

export type AccountResult = { ok: true } | { ok: false; reason: AccountFailure }

/** Sign-in methods offered through the browser (Google needs the server configured for it). */
export interface SignInProviders {
  google: boolean
}

export type DevicesResult = { ok: true; devices: DeviceSession[] } | { ok: false; reason: AccountFailure }

/**
 * Signing in found data on this computer that isn't in the account (#241): made before ever signing
 * in, or synced with another account. The person decides, either way: sync it to this account
 * (`merge`), or delete it from this computer and take the account's data (`replace`). Whichever is
 * chosen, this computer's data is backed up first.
 */
export interface SignInChoice {
  /** Tasks, projects, notes, events, focus sessions and saved filters on this computer (0 if it only
   *  has settings). */
  localRecords: number
  /** The account the data was synced with, when it isn't this one: its email (null if this computer
   *  never kept it), and whether that's this account's email (an account deleted and created again).
   *  Absent for data from before any sign-in. */
  fromAccount?: { email: string | null; sameEmail: boolean }
}

export type SignInResult = AccountResult | { ok: 'choose'; choice: SignInChoice }

export const firstSyncChoiceSchema = z.enum(['merge', 'replace'])
export type FirstSyncChoice = z.infer<typeof firstSyncChoiceSchema>

/** `backupPath`: where this computer's data was saved before the choice was applied. */
export type CompleteSignInResult = { ok: true; backupPath: string } | { ok: false; reason: AccountFailure }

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

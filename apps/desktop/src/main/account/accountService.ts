import type { AccountResult, AccountStatus, SignInInput, SignUpInput, SignUpResult } from '@ekagram/contract'
import {
  SyncEngine,
  type DroppedMutation,
  type OnlineMonitor,
  type SyncStatus,
  type SyncStorage,
  type SyncTransport
} from '@ekagram/sync-client'
import type { AuthApi } from './authApi'
import type { StoredSession } from './tokenStore'

// Local ↔ remote mode for the desktop (#120). Signed out, the app is local-only, as it always was.
// Signing in stores the session (encrypted), switches the database into sync mode, which queues
// every local record for upload, and starts the sync engine. Signing out pushes what it can, ends
// the session, and returns to local mode with every record kept.
//
// Those kept records belong to the account that synced them, so this device only signs in to that
// account again; another account would get them uploaded into it. (Starting fresh, or deciding
// what to do with them, is #121.) Records made before the first sign-in belong to no one yet.

export interface AccountDeps {
  auth: AuthApi
  session: {
    load(): StoredSession | null
    save(session: StoredSession): void
    clear(): void
  }
  db: {
    isSyncEnabled(): boolean
    /** Starts sync mode for an account, queueing every local record for upload. */
    enableSync(accountId: string): void
    disableSync(): void
    /** The account this device's data belongs to, or null if it never synced. */
    getSyncAccountId(): string | null
    setLocalChangeListener(listener: (() => void) | null): void
  }
  storage: SyncStorage
  /** Builds the transport; requests read their token through `token()` on every call. */
  transport(token: () => string | null): SyncTransport
  online?: OnlineMonitor
  /** Tells every window the account status changed. */
  onStatus(status: AccountStatus): void
  onDropped?(dropped: DroppedMutation): void
  /** Persisting the session failed: it lasts for this run only. */
  onSessionNotSaved?(err: unknown): void
}

/** How long sign-out waits for a last push before giving up on it. */
const SIGN_OUT_PUSH_TIMEOUT_MS = 5000

/** A SyncStorage that does nothing once its engine has been replaced or stopped. An engine stopped
 *  mid-attempt finishes that attempt; this keeps it from writing records, cursors or acknowledgements
 *  into a database that has since moved on (signed out, or signed in again). */
function fenced(storage: SyncStorage, live: () => boolean): SyncStorage {
  return {
    getCursor: () => storage.getCursor(),
    peekOutbox: async (limit) => (live() ? storage.peekOutbox(limit) : []),
    outboxSize: () => storage.outboxSize(),
    removeFromOutbox: async (ids) => {
      if (live()) await storage.removeFromOutbox(ids)
    },
    applyChanges: async (changes, cursor, options) => {
      if (live()) await storage.applyChanges(changes, cursor, options)
    },
    beginReset: async () => {
      if (live()) await storage.beginReset()
    }
  }
}

export class AccountService {
  private session: StoredSession | null = null
  private engine: SyncEngine | null = null
  private syncStatus: SyncStatus | null = null
  /** Bumped whenever an engine stops: anything an older engine still does is ignored. */
  private generation = 0

  constructor(private readonly deps: AccountDeps) {}

  /** Resumes remote mode after a restart. */
  init(): void {
    this.session = this.deps.session.load()
    if (this.session) {
      // A session without sync mode (e.g. a database restored from a local-mode backup) resumes too,
      // unless that database belongs to someone else.
      const owner = this.deps.db.getSyncAccountId()
      if (owner && owner !== this.session.user.id) {
        this.deps.session.clear()
        this.session = null
      } else {
        if (!this.deps.db.isSyncEnabled()) this.deps.db.enableSync(this.session.user.id)
        this.startEngine()
      }
    }
    this.emit()
  }

  getStatus(): AccountStatus {
    if (!this.session) return { user: null, sync: null }
    const s = this.syncStatus
    return {
      user: this.session.user,
      sync: s
        ? { state: s.state, pending: s.pending, lastSyncedAt: s.lastSyncedAt, error: s.error }
        : { state: 'stopped', pending: 0, lastSyncedAt: null, error: null }
    }
  }

  async signIn(input: SignInInput): Promise<AccountResult> {
    const result = await this.deps.auth.signIn(input)
    if (!result.ok) return result

    const { token, user } = result.value
    const owner = this.session?.user.id ?? this.deps.db.getSyncAccountId()
    if (owner && owner !== user.id) {
      // This device holds another account's data: don't mix it into this one.
      void this.deps.auth.signOut(token)
      return { ok: false, reason: 'other_account' }
    }

    const session = { token, user }
    try {
      this.deps.session.save(session)
    } catch (err) {
      this.deps.onSessionNotSaved?.(err)
    }
    const resuming = this.session !== null && this.engine !== null
    this.session = session
    if (resuming) {
      // Signed in again after the session expired: carry on where sync stopped, with the new token.
      void this.engine!.syncNow()
    } else {
      this.deps.db.enableSync(user.id)
      this.startEngine()
    }
    this.emit()
    return { ok: true }
  }

  async signUp(input: SignUpInput): Promise<SignUpResult> {
    const result = await this.deps.auth.signUp(input)
    return result.ok ? { ok: true, verificationSent: true } : result
  }

  async signOut(): Promise<void> {
    const session = this.session
    if (!session) return
    try {
      if (this.engine) {
        // Push what's pending first, if the server answers quickly; local records are kept either way.
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          this.engine.syncNow(),
          new Promise((resolve) => (timer = setTimeout(resolve, SIGN_OUT_PUSH_TIMEOUT_MS)))
        ]).finally(() => clearTimeout(timer))
      }
    } catch {
      // A failed last push doesn't stop the sign-out.
    } finally {
      this.stopEngine()
      void this.deps.auth.signOut(session.token)
      this.deps.db.disableSync()
      this.deps.session.clear()
      this.session = null
      this.emit()
    }
  }

  async syncNow(): Promise<void> {
    await this.engine?.syncNow()
  }

  /** Stops syncing (app quitting); the session and sync mode stay for the next launch. */
  shutdown(): void {
    this.stopEngine()
  }

  private startEngine() {
    this.stopEngine()
    const generation = this.generation
    const live = () => generation === this.generation
    // A stopped engine keeps its own (old) token: it must never act for the current session.
    const startToken = this.session?.token ?? null
    const engine = new SyncEngine({
      storage: fenced(this.deps.storage, live),
      transport: this.deps.transport(() => (live() ? (this.session?.token ?? null) : startToken)),
      online: this.deps.online
    })
    engine.onStatus((status) => {
      if (!live()) return
      this.syncStatus = status
      this.emit()
    })
    engine.onDropped((dropped) => {
      if (live()) this.deps.onDropped?.(dropped)
    })
    this.deps.db.setLocalChangeListener(() => engine.notifyChange())
    this.engine = engine
    engine.start()
  }

  private stopEngine() {
    this.generation++
    this.deps.db.setLocalChangeListener(null)
    this.engine?.stop()
    this.engine = null
    this.syncStatus = null
  }

  private emit() {
    this.deps.onStatus(this.getStatus())
  }
}

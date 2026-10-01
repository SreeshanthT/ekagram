import type {
  AccountStatus,
  CompleteSignInResult,
  FirstSyncChoice,
  SignInChoice,
  SignInInput,
  SignInResult,
  SignUpInput,
  SignUpResult
} from '@ekagram/contract'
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
// First sign-in (#121): if this computer already has records, the user decides before anything
// syncs. Records made before ever signing in can be merged into the account (uploaded; the newest
// edit of each record wins) or replaced by the account's data. Records that belong to a different
// account can only be replaced: merging would mix two people's data. Either way this computer's
// data is backed up first. The upload itself is the outbox: persistent, pushed in batches, and
// idempotent by mutation id, so an interrupted upload resumes without duplicates.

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
    /** Tasks, projects, sessions and filters on this device. */
    countLocalRecords(): number
    /** Empties this device's data and sync state (after a backup). */
    resetLocalData(): void
    setLocalChangeListener(listener: (() => void) | null): void
  }
  /** Saves a copy of this device's data and returns where. */
  backup(): string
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
  /** Signed in on the server, waiting for the user's choice about this computer's data. */
  private pending: { session: StoredSession; choice: SignInChoice } | null = null
  /** Size of the first upload after signing in, while it runs. */
  private uploadTotal: number | null = null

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
    if (s && this.uploadTotal !== null && s.pending === 0 && s.state === 'idle') this.uploadTotal = null
    const upload =
      this.uploadTotal !== null && s
        ? { total: this.uploadTotal, remaining: Math.min(s.pending, this.uploadTotal) }
        : null
    return {
      user: this.session.user,
      sync: s
        ? { state: s.state, pending: s.pending, lastSyncedAt: s.lastSyncedAt, error: s.error, upload }
        : { state: 'stopped', pending: 0, lastSyncedAt: null, error: null, upload }
    }
  }

  async signIn(input: SignInInput): Promise<SignInResult> {
    const result = await this.deps.auth.signIn(input)
    if (!result.ok) return result
    this.cancelPending()

    const session = result.value
    if (this.session?.user.id === session.user.id && this.engine) {
      // Signed in again after the session expired: carry on where sync stopped, with the new token.
      this.adopt(session)
      void this.engine.syncNow()
      this.emit()
      return { ok: true }
    }

    const owner = this.session?.user.id ?? this.deps.db.getSyncAccountId()
    const localRecords = this.deps.db.countLocalRecords()
    const choice: SignInChoice | null =
      owner && owner !== session.user.id
        ? { kind: 'other_account', localRecords }
        : !owner && localRecords > 0
          ? { kind: 'existing_data', localRecords }
          : null
    if (choice && localRecords > 0) {
      this.pending = { session, choice }
      return { ok: 'choose', choice }
    }
    // Nothing that needs asking: a returning account (edits made while signed out are uploaded), an
    // empty computer, or another account's leftovers with no records left in them.
    if (choice) this.leaveCurrentAccount()
    if (owner && owner !== session.user.id) this.deps.db.resetLocalData()
    this.start(session)
    return { ok: true }
  }

  /** Applies the user's choice for this computer's data, then starts syncing. */
  async completeSignIn(choice: FirstSyncChoice): Promise<CompleteSignInResult> {
    const pending = this.pending
    if (!pending) return { ok: false, reason: 'invalid_input' }
    if (pending.choice.kind === 'other_account' && choice === 'merge') return { ok: false, reason: 'invalid_input' }
    this.pending = null

    const backupPath = this.deps.backup()
    this.leaveCurrentAccount()
    if (choice === 'replace') this.deps.db.resetLocalData()
    this.start(pending.session)
    return { ok: true, backupPath }
  }

  /** The user backed out of the choice: end the session that was waiting for it. */
  cancelSignIn(): void {
    this.cancelPending()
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

  private cancelPending() {
    if (this.pending) void this.deps.auth.signOut(this.pending.session.token)
    this.pending = null
  }

  /** Before switching to another account's session: stop syncing and end the current session. */
  private leaveCurrentAccount() {
    if (!this.session) return
    this.stopEngine()
    void this.deps.auth.signOut(this.session.token)
    this.deps.db.disableSync()
    this.deps.session.clear()
    this.session = null
  }

  private adopt(session: StoredSession) {
    try {
      this.deps.session.save(session)
    } catch (err) {
      this.deps.onSessionNotSaved?.(err)
    }
    this.session = session
  }

  /** Signs in for real: sync mode on (queueing this computer's records for upload), engine started. */
  private start(session: StoredSession) {
    this.adopt(session)
    this.deps.db.enableSync(session.user.id)
    this.uploadTotal = null
    this.startEngine()
    // The first status from the engine carries the outbox size: that's the upload to show progress for.
    const generation = this.generation
    void this.deps.storage.outboxSize().then((total) => {
      if (generation === this.generation && total > 0) {
        this.uploadTotal = total
        this.emit()
      }
    })
    this.emit()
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

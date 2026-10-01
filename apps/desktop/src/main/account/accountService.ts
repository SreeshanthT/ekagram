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

export interface AccountDeps {
  auth: AuthApi
  session: {
    load(): StoredSession | null
    save(session: StoredSession): void
    clear(): void
  }
  db: {
    isSyncEnabled(): boolean
    enableSync(): void
    disableSync(): void
    setLocalChangeListener(listener: (() => void) | null): void
  }
  storage: SyncStorage
  /** Builds the transport; requests read the current token through `token()` on every call. */
  transport(token: () => string | null): SyncTransport
  online?: OnlineMonitor
  /** Tells every window something changed (status, or records pulled from the server). */
  onStatus(status: AccountStatus): void
  onDropped?(dropped: DroppedMutation): void
}

/** How long sign-out waits for a last push before giving up on it. */
const SIGN_OUT_PUSH_TIMEOUT_MS = 5000

export class AccountService {
  private session: StoredSession | null = null
  private engine: SyncEngine | null = null
  private syncStatus: SyncStatus | null = null

  constructor(private readonly deps: AccountDeps) {}

  /** Resumes remote mode after a restart. */
  init(): void {
    this.session = this.deps.session.load()
    if (this.session && this.deps.db.isSyncEnabled()) this.startEngine()
    else if (this.session) {
      // A session without sync mode (e.g. a database restored from a local-mode backup): resume it.
      this.deps.db.enableSync()
      this.startEngine()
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
    const sameAccount = this.session?.user.id === user.id
    if (this.session && !sameAccount) await this.signOut()

    this.session = { token, user }
    this.deps.session.save(this.session)
    if (sameAccount && this.engine) {
      // Signed in again after the session expired: carry on where sync stopped.
      void this.engine.syncNow()
    } else {
      this.deps.db.enableSync()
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
    if (this.engine) {
      // Push what's pending first, if the server answers quickly; local records are kept either way.
      await Promise.race([
        this.engine.syncNow(),
        new Promise((resolve) => setTimeout(resolve, SIGN_OUT_PUSH_TIMEOUT_MS))
      ])
      this.stopEngine()
    }
    void this.deps.auth.signOut(session.token)
    this.deps.db.disableSync()
    this.deps.session.clear()
    this.session = null
    this.emit()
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
    const engine = new SyncEngine({
      storage: this.deps.storage,
      transport: this.deps.transport(() => this.session?.token ?? null),
      online: this.deps.online
    })
    engine.onStatus((status) => {
      this.syncStatus = status
      this.emit()
    })
    if (this.deps.onDropped) engine.onDropped(this.deps.onDropped)
    this.deps.db.setLocalChangeListener(() => engine.notifyChange())
    this.engine = engine
    engine.start()
  }

  private stopEngine() {
    this.deps.db.setLocalChangeListener(null)
    this.engine?.stop()
    this.engine = null
    this.syncStatus = null
  }

  private emit() {
    this.deps.onStatus(this.getStatus())
  }
}

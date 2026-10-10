import {
  AI_CONSENT_VERSION,
  choiceAllowsMerge,
  ENTITY_LIMITS,
  type DeletableSyncEntity,
  type Entitlements
} from '@ekagram/contract'
import { createRefusalRecheck } from '@ekagram/core'
import type { AiRunResult } from '@ekagram/contract/ai-stream'
import type {
  AccountExport,
  AiChatResult,
  AiChatSubject,
  AccountResult,
  AccountStatus,
  AiStatusResult,
  CalendarConnectionResult,
  CalendarConnectResult,
  CompleteSignInResult,
  DevicesResult,
  FirstSyncChoice,
  SignInChoice,
  SignInInput,
  SignInProviders,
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
import type { AccountApi, ApiOutcome } from './accountApi'
import { connectGoogleCalendar } from './calendarConnect'
import type { AuthApi, AuthOutcome, SignedInUser } from './authApi'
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
//
// Plan limits (#119): a record the server refuses for a limit stays on this computer, held back from
// sync, and is uploaded once the account's entitlements show room for it again.

export interface AccountDeps {
  auth: AuthApi
  /** The account's own endpoints (profile, export, devices, deletion), as the given session. */
  accountApi(token: string): AccountApi
  /** Google sign-in through the system browser; resolves when it's done, failed or aborted. */
  googleSignIn(signal: AbortSignal): Promise<AuthOutcome<{ token: string; user: SignedInUser }>>
  /** Which browser sign-in methods the server offers. */
  providers(): Promise<SignInProviders>
  /** Opens a page in the user's browser (connecting Google Calendar). */
  openExternal(url: string): Promise<void>
  session: {
    load(): StoredSession | null
    save(session: StoredSession): void
    clear(): void
  }
  db: {
    isSyncEnabled(): boolean
    /** Starts sync mode for an account, queueing every local record for upload. */
    enableSync(accountId: string, email: string): void
    disableSync(): void
    /** The account this device's data belongs to, or null if it never synced. */
    getSyncAccountId(): string | null
    /** That account's email, if known; and keeping it, for devices that synced before it was kept. */
    getSyncAccountEmail(): string | null
    setSyncAccountEmail(email: string): void
    /** Tasks, projects, sessions and filters on this device. */
    countLocalRecords(): number
    /** Records (even deleted), settings or unpushed changes: anything emptying the device would lose. */
    hasLocalData(): boolean
    /** Empties this device's data and sync state (after a backup). */
    resetLocalData(): void
    /** Back to local mode with no owning account (that account was erased). */
    releaseSyncAccount(): void
    /** Size of the first upload, kept across restarts for its progress bar. */
    getUploadTotal(): number | null
    setUploadTotal(total: number | null): void
    setLocalChangeListener(listener: (() => void) | null): void
    /** Keeps a record the server refused for a plan limit on this device, out of sync for now. */
    holdRecord(entity: DeletableSyncEntity, id: string): void
    heldCounts(): Partial<Record<DeletableSyncEntity, number>>
    /** Queues held records for upload again, up to the room per entity (null: all). */
    requeueHeld(room: Partial<Record<DeletableSyncEntity, number | null>>): number
  }
  /** Saves a copy of this device's data and returns where. */
  backup(): string
  storage: SyncStorage
  /** Builds the transport; requests read their token through `token()` on every call. */
  transport(token: () => string | null): SyncTransport
  online?: OnlineMonitor
  /** Tells every window the account status changed. */
  onStatus(status: AccountStatus): void
  /** This device's records were replaced wholesale: every window reloads what it shows. */
  onLocalDataReplaced(): void
  onDropped?(dropped: DroppedMutation): void
  /** Persisting the session failed: it lasts for this run only. */
  onSessionNotSaved?(err: unknown): void
  /** The safety backup failed; the sign-in choice stays open. */
  onBackupFailed?(err: unknown): void
}

/** How long sign-out waits for a last push before giving up on it. */
const SIGN_OUT_PUSH_TIMEOUT_MS = 5000

/** While records are held back, how often the server may be asked whether there's room yet. */
const HELD_RECHECK_MS = 60_000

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
  /** From GET /me: when the account will be erased, if its deletion is scheduled. */
  private deletionScheduledFor: string | null = null
  /** Bumped by every local change to the deletion state: a GET /me that started earlier is stale. */
  private deletionVersion = 0
  /** A Google sign-in waiting on the browser. */
  private googleAttempt: AbortController | null = null
  /** The account's plan, limits and use, as last fetched. */
  private entitlements: Entitlements | null = null
  /** A fetch of the entitlements in flight (for the session it started with), and when one last started. */
  private entitlementsFetch: { session: StoredSession; done: Promise<void> } | null = null
  private entitlementsFetchedAt = 0
  /** Records held back this session, and how many of those were held for the first time (the UI
   *  announces increases; one requeued and refused again isn't news). */
  private everHeld = new Set<string>()
  private newlyHeld = 0
  private emitQueued = false

  /** A Google Calendar connection waiting on the browser. */
  private calendarConnecting: AbortController | null = null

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
        if (!this.deps.db.isSyncEnabled()) this.deps.db.enableSync(this.session.user.id, this.session.user.email)
        // Kept up to date (computers that synced before #239 never stored it).
        else this.deps.db.setSyncAccountEmail(this.session.user.email)
        this.startEngine()
        void this.refreshAccount()
      }
    }
    this.emit()
  }

  getStatus(): AccountStatus {
    const choice = this.pending?.choice ?? null
    if (!this.session) return { user: null, sync: null, choice, plan: null }
    const s = this.syncStatus
    const total = this.deps.db.getUploadTotal()
    // Until the engine reports (right after a restart), assume nothing of the upload is done yet.
    const upload = total !== null ? { total, remaining: s ? Math.min(s.pending, total) : total } : null
    return {
      user: { ...this.session.user, deletionScheduledFor: this.deletionScheduledFor },
      sync: s
        ? { state: s.state, pending: s.pending, lastSyncedAt: s.lastSyncedAt, error: s.error, upload }
        : { state: 'stopped', pending: 0, lastSyncedAt: null, error: null, upload },
      choice,
      plan: {
        entitlements: this.entitlements,
        held: Object.values(this.deps.db.heldCounts()).reduce((sum, n) => sum + n, 0),
        newlyHeld: this.newlyHeld
      }
    }
  }

  async signIn(input: SignInInput): Promise<SignInResult> {
    return this.signedIn(await this.deps.auth.signIn(input))
  }

  async providers(): Promise<SignInProviders> {
    try {
      return await this.deps.providers()
    } catch {
      return { google: false }
    }
  }

  /** Signs in with Google in the user's browser (one attempt at a time; a new one replaces it). */
  async signInWithGoogle(): Promise<SignInResult> {
    this.googleAttempt?.abort()
    const attempt = new AbortController()
    this.googleAttempt = attempt
    try {
      return await this.signedIn(await this.deps.googleSignIn(attempt.signal))
    } finally {
      if (this.googleAttempt === attempt) this.googleAttempt = null
    }
  }

  cancelGoogleSignIn(): void {
    this.googleAttempt?.abort()
  }

  /** After authenticating, by any method: resume, ask about this device's data, or start syncing. */
  private async signedIn(result: AuthOutcome<StoredSession>): Promise<SignInResult> {
    if (!result.ok) return result
    this.cancelPending()

    const session = result.value
    if (this.session?.user.id === session.user.id && this.engine) {
      // Signed in again after the session expired: carry on where sync stopped, with the new token.
      this.adopt(session)
      this.deps.db.setSyncAccountEmail(session.user.email)
      void this.engine.syncNow()
      this.emit()
      void this.refreshAccount()
      return { ok: true }
    }

    const owner = this.session?.user.id ?? this.deps.db.getSyncAccountId()
    const otherAccount = owner !== null && owner !== session.user.id
    if (otherAccount || (!owner && this.deps.db.hasLocalData())) {
      // Another account's data must never be uploaded, and data from before the first sign-in is the
      // user's call: ask, even if it's only settings (they'd overwrite the account's). An account
      // with the owner's email is that account created again (#239): its data may be merged.
      const ownerEmail = this.session?.user.email ?? this.deps.db.getSyncAccountEmail()
      const choice: SignInChoice = {
        kind: !otherAccount
          ? 'existing_data'
          : sameEmail(ownerEmail, session.user.email)
            ? 'same_email'
            : 'other_account',
        localRecords: this.deps.db.countLocalRecords()
      }
      if (this.deps.db.hasLocalData() || this.session) {
        this.pending = { session, choice }
        this.emit()
        return { ok: 'choose', choice }
      }
      // Another account's leftovers with nothing in them: nothing to lose, nothing to ask.
      this.deps.db.resetLocalData()
    }
    // A returning account (edits made while signed out are uploaded) or an empty computer.
    await this.start(session)
    return { ok: true }
  }

  /** Applies the user's choice for this computer's data, then starts syncing. */
  async completeSignIn(choice: FirstSyncChoice): Promise<CompleteSignInResult> {
    const pending = this.pending
    if (!pending) return { ok: false, reason: 'invalid_input' }
    if (choice === 'merge' && !choiceAllowsMerge(pending.choice)) return { ok: false, reason: 'invalid_input' }

    // The backup comes first; if it can't be written, nothing changes and the choice stays open.
    let backupPath: string
    try {
      backupPath = this.deps.backup()
    } catch (err) {
      this.deps.onBackupFailed?.(err)
      return { ok: false, reason: 'backup_failed' }
    }
    this.pending = null
    // Signed in as another account still: push its pending changes and sign it out properly.
    if (this.session) await this.signOut()
    if (choice === 'replace') {
      this.deps.db.resetLocalData()
      this.deps.onLocalDataReplaced()
    }
    await this.start(pending.session)
    return { ok: true, backupPath }
  }

  /** The user backed out of the choice: end the session that was waiting for it. */
  cancelSignIn(): void {
    this.cancelPending()
    this.emit()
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
      this.deletionScheduledFor = null
      this.forgetPlan()
      this.emit()
    }
  }

  async syncNow(): Promise<void> {
    await this.engine?.syncNow()
  }

  /** Everything the account holds on the server, as the API exports it. */
  async exportData(): Promise<ApiOutcome<AccountExport>> {
    if (!this.session) return { ok: false, reason: 'unavailable' }
    return this.checked(await this.api().exportData())
  }

  async listDevices(): Promise<DevicesResult> {
    if (!this.session) return { ok: false, reason: 'unavailable' }
    const result = this.checked(await this.api().listDevices())
    return result.ok ? { ok: true, devices: result.value } : result
  }

  /** Signs another device out (this one signs out with signOut, which also returns to local mode). */
  async revokeDevice(id: string): Promise<AccountResult> {
    if (!this.session) return { ok: false, reason: 'unavailable' }
    const result = this.checked(await this.api().revokeDevice(id))
    return result.ok ? { ok: true } : result
  }

  /** Whether AI is available for the account, what answers, and whether it consented (#151). */
  async aiStatus(): Promise<AiStatusResult> {
    if (!this.session) return { ok: false, reason: 'session_expired' }
    const result = this.checked(await this.api().getAiStatus())
    return result.ok ? { ok: true, status: result.value } : result
  }

  /** Agrees to the current AI consent (for the services the status names). */
  async giveAiConsent(providers: string[]): Promise<AccountResult> {
    if (!this.session) return { ok: false, reason: 'unavailable' }
    const result = this.checked(await this.api().giveAiConsent(AI_CONSENT_VERSION, providers))
    return result.ok ? { ok: true } : result
  }

  async withdrawAiConsent(): Promise<AccountResult> {
    if (!this.session) return { ok: false, reason: 'unavailable' }
    const result = this.checked(await this.api().withdrawAiConsent())
    return result.ok ? { ok: true } : result
  }

  /** The "Ask doubts" conversation about a task or note (#150). */
  async aiChat(subject: AiChatSubject): Promise<AiChatResult> {
    if (!this.session) return { ok: false, reason: 'unavailable' }
    const result = this.checked(await this.api().getAiChat(subject))
    return result.ok ? { ok: true, chat: result.value } : result
  }

  async clearAiChat(subject: AiChatSubject): Promise<AccountResult> {
    if (!this.session) return { ok: false, reason: 'unavailable' }
    const result = this.checked(await this.api().clearAiChat(subject))
    return result.ok ? { ok: true } : result
  }

  async clearAllAiChats(): Promise<AccountResult> {
    if (!this.session) return { ok: false, reason: 'unavailable' }
    const result = this.checked(await this.api().clearAllAiChats())
    return result.ok ? { ok: true } : result
  }

  /** Runs an AI feature as this account (#148): text streams to `onDelta`. */
  async runAi(
    feature: string,
    input: unknown,
    onDelta: (text: string) => void,
    signal: AbortSignal
  ): Promise<AiRunResult> {
    if (!this.session) return { ok: false, reason: 'session_expired', partial: '' }
    const result = await this.api().runAi(feature, input, onDelta, signal)
    if (!result.ok && result.reason === 'session_expired') void this.engine?.syncNow()
    return result
  }

  /** The account's Google Calendar connection (#146). */
  async calendar(): Promise<CalendarConnectionResult> {
    if (!this.session) return { ok: false, reason: 'unavailable' }
    const result = this.checked(await this.api().getCalendar())
    return result.ok ? { ok: true, connection: result.value } : result
  }

  /** Connects Google Calendar through the browser; resolves once Google has answered (or it's
   *  cancelled). Starting again cancels an attempt still waiting. */
  async connectCalendar(): Promise<CalendarConnectResult> {
    if (!this.session) return { ok: false, reason: 'unavailable' }
    this.calendarConnecting?.abort()
    const attempt = new AbortController()
    this.calendarConnecting = attempt
    const api = this.api()
    try {
      return await connectGoogleCalendar({
        start: async (returnTo) => this.checked(await api.connectCalendar(returnTo)),
        finish: async (state, code) => this.checked(await api.finishCalendar(state, code)),
        openExternal: (url) => this.deps.openExternal(url),
        signal: attempt.signal
      })
    } finally {
      if (this.calendarConnecting === attempt) this.calendarConnecting = null
    }
  }

  /** Stops waiting for the browser (the person gave up on Google's page). */
  cancelConnectCalendar(): void {
    this.calendarConnecting?.abort()
  }

  /** Asks the server to sync with Google Calendar now (within a minute). */
  async syncCalendar(): Promise<AccountResult> {
    if (!this.session) return { ok: false, reason: 'unavailable' }
    const result = this.checked(await this.api().syncCalendar())
    return result.ok ? { ok: true } : result
  }

  async disconnectCalendar(): Promise<AccountResult> {
    if (!this.session) return { ok: false, reason: 'unavailable' }
    const result = this.checked(await this.api().disconnectCalendar())
    return result.ok ? { ok: true } : result
  }

  /** Schedules the account for deletion; it can be cancelled until the date in the status. */
  async requestDeletion(): Promise<AccountResult> {
    if (!this.session) return { ok: false, reason: 'unavailable' }
    const result = this.checked(await this.api().requestDeletion())
    if (!result.ok) return result
    this.deletionVersion++
    this.deletionScheduledFor = result.value.deletionScheduledFor
    this.emit()
    return { ok: true }
  }

  async cancelDeletion(): Promise<AccountResult> {
    if (!this.session) return { ok: false, reason: 'unavailable' }
    const result = this.checked(await this.api().cancelDeletion())
    if (!result.ok) return result
    this.deletionVersion++
    this.deletionScheduledFor = null
    this.emit()
    return { ok: true }
  }

  /** Re-reads the account's server-side state (e.g. when Settings opens). */
  async refresh(): Promise<void> {
    await this.refreshAccount()
  }

  private api() {
    return this.deps.accountApi(this.session!.token)
  }

  /** A request found the session gone: let the engine find out too, so the status asks to sign in. */
  private checked<T>(result: ApiOutcome<T>): ApiOutcome<T> {
    if (!result.ok && result.reason === 'session_expired') void this.engine?.syncNow()
    return result
  }

  /** Reads the account's server-side state (a scheduled deletion, the plan). Best effort: offline keeps
   *  the last, and a reply that started before a local change to the deletion is ignored. */
  private async refreshAccount() {
    const session = this.session
    if (!session) return
    const version = this.deletionVersion
    const [me] = await Promise.all([this.deps.accountApi(session.token).getMe(), this.refreshEntitlements(true)])
    if (me.ok && this.session === session && version === this.deletionVersion) {
      this.deletionScheduledFor = me.value.deletionScheduledFor
      this.emit()
    }
  }

  /**
   * Fetches the plan's limits and use (one fetch at a time per session), then uploads held records
   * there's room for. Unless forced (sign-in, Settings opening, coming back online), at most once per
   * HELD_RECHECK_MS: a refusal or a finished sync asking again can't turn into a loop.
   */
  private refreshEntitlements(force = false): Promise<void> {
    const session = this.session
    if (!session) return Promise.resolve()
    if (this.entitlementsFetch?.session === session) return this.entitlementsFetch.done
    if (!force && Date.now() - this.entitlementsFetchedAt < HELD_RECHECK_MS) return Promise.resolve()
    this.entitlementsFetchedAt = Date.now()
    const fetch = {
      session,
      done: (async () => {
        const result = await this.deps.accountApi(session.token).getEntitlements()
        if (!result.ok || this.session !== session) return
        this.entitlements = result.value
        this.requeueWithRoom(result.value)
        this.emit()
      })().finally(() => {
        if (this.entitlementsFetch === fetch) this.entitlementsFetch = null
      })
    }
    this.entitlementsFetch = fetch
    return fetch.done
  }

  /** One plan read soon after a refusal (#140); see createRefusalRecheck. */
  private readonly recheck = createRefusalRecheck({
    lastReadAt: () => this.entitlementsFetchedAt,
    inFlight: () => this.entitlementsFetch?.done ?? null,
    read: () => void this.refreshEntitlements(true)
  })

  /** Held records go back in the outbox (the write tells the engine), as many of each kind as the
   *  plan has room for, oldest first. */
  private requeueWithRoom(entitlements: Entitlements) {
    const room: Partial<Record<DeletableSyncEntity, number | null>> = {}
    for (const entity of Object.keys(this.deps.db.heldCounts()) as DeletableSyncEntity[]) {
      const key = ENTITY_LIMITS[entity]
      const limit = key ? entitlements.limits[key] : null
      room[entity] = typeof limit === 'number' ? Math.max(0, limit - (entitlements.usage[key!] ?? 0)) : null
    }
    this.deps.db.requeueHeld(room)
  }

  /** The server refused a change: keep a refused new record here, and find out what the plan allows. */
  private dropped(dropped: DroppedMutation) {
    const { mutation, reason } = dropped
    if (reason === 'limit_reached' && mutation.op === 'upsert' && mutation.entity !== 'setting') {
      this.deps.db.holdRecord(mutation.entity, mutation.data.id)
      const key = `${mutation.entity}:${mutation.data.id}`
      if (!this.everHeld.has(key)) {
        this.everHeld.add(key)
        this.newlyHeld++
        // A record held for the first time changes the plan's use: read it again soon. (An edit to a
        // record already held is refused too, every time; that mustn't keep asking.)
        this.recheck.schedule()
      }
      // A push refused in bulk (a first upload past a limit) reports once, not once per record.
      this.emitSoon()
    }
    this.deps.onDropped?.(dropped)
  }

  private emitSoon() {
    if (this.emitQueued) return
    this.emitQueued = true
    queueMicrotask(() => {
      this.emitQueued = false
      this.emit()
    })
  }

  /** The session stopped working after the account's deletion date: the account is gone. Return this
   *  computer to local mode with its data free to merge into any account later. */
  private forgetErasedAccount() {
    this.stopEngine()
    this.deps.db.releaseSyncAccount()
    this.deps.session.clear()
    this.session = null
    this.deletionScheduledFor = null
    this.forgetPlan()
    this.emit()
  }

  private forgetPlan() {
    this.recheck.cancel()
    this.entitlements = null
    this.entitlementsFetch = null
    this.entitlementsFetchedAt = 0
    this.everHeld.clear()
    this.newlyHeld = 0
  }

  /** Stops syncing (app quitting); the session and sync mode stay for the next launch. A sign-in still
   *  waiting for a choice is ended. */
  shutdown(): void {
    this.recheck.cancel()
    this.googleAttempt?.abort()
    this.cancelPending()
    this.stopEngine()
  }

  private cancelPending() {
    if (this.pending) void this.deps.auth.signOut(this.pending.session.token)
    this.pending = null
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
  private async start(session: StoredSession) {
    this.adopt(session)
    this.deps.db.enableSync(session.user.id, session.user.email)
    // Everything enableSync queued is the first upload: its size drives the progress bar. Measured
    // before the engine starts pushing.
    const total = await this.deps.storage.outboxSize()
    this.deps.db.setUploadTotal(total > 0 ? total : null)
    this.deletionScheduledFor = null
    this.forgetPlan()
    this.startEngine()
    this.emit()
    void this.refreshAccount()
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
      if (
        status.state === 'unauthorized' &&
        this.deletionScheduledFor &&
        Date.parse(this.deletionScheduledFor) <= Date.now()
      ) {
        return this.forgetErasedAccount()
      }
      // Back online (or signed in again) after a problem: the account may have changed meanwhile.
      const recovered =
        status.state === 'idle' &&
        this.syncStatus !== null &&
        this.syncStatus.state !== 'idle' &&
        this.syncStatus.state !== 'syncing'
      // The first upload is done once nothing is pending after a successful sync.
      if (status.state === 'idle' && status.pending === 0) this.deps.db.setUploadTotal(null)
      this.syncStatus = status
      if (recovered) void this.refreshAccount()
      // Records held back for a limit: now and then (refreshEntitlements limits it), ask for room.
      else if (status.state === 'idle' && Object.keys(this.deps.db.heldCounts()).length > 0) {
        void this.refreshEntitlements()
      }
      this.emit()
    })
    engine.onDropped((dropped) => {
      if (live()) this.dropped(dropped)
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

/** Whether two emails name the same mailbox, as accounts compare them (case and spaces aside). */
function sameEmail(a: string | null | undefined, b: string): boolean {
  return !!a && a.trim().toLowerCase() === b.trim().toLowerCase()
}

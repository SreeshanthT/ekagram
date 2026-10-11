import { AI_CONSENT_VERSION } from '@ekagram/contract/constants'
import { webApp } from '../webApp'
import { webCatalog } from '../webCatalog'
import type {
  AiChat,
  AiStatus,
  CalendarConnection,
  CalendarConnectStart,
  CalendarFinishResult,
  AccountFailure,
  AccountStatus,
  DeletableSyncEntity,
  DeviceSyncStatus,
  Entitlements
} from '@ekagram/contract'
import { ENTITY_LIMITS } from '@ekagram/contract/limits'
import { statusFailure } from '@ekagram/contract/auth'
import { runAiFeature } from '@ekagram/contract/ai-stream'
import { createApiClient } from '@ekagram/api-client'
import { SyncEngine, createHttpTransport, type OnlineMonitor, type SyncStatus } from '@ekagram/sync-client'
import { createRefusalRecheck, todayIso } from '@ekagram/core'
import Dexie from 'dexie'
import type { PlatformApi } from '@ekagram/ui'
import { auth, useSession } from '../auth/session'
import { API_URL } from '../config'
import { savedTimer } from './browserTimer'
import { download } from './files'
import { browserOnboarding, createTimer, unavailable, webCapabilities, webFiles, webWindows } from './common'
import { accountDatabaseName, openLocalDatabase } from './db'
import { askForReminderNotifications, startReminders } from './reminders'
import { createLocalStore } from './store'
import { createIndexedDbSyncStorage } from './syncStorage'

// PlatformApi for a signed-in browser (#124): the account's copy in its own IndexedDB database
// (ekagram-<userId>), every write queued for sync, and the sync engine pushing and pulling against
// the API with the session cookie. The web counterpart of the desktop's remote mode.
//
// Tabs: each tab has its own store and timer, but only one runs the sync engine (a Web Lock picks
// it). The others pass their changes to it, and it tells them the sync status, over a BroadcastChannel.

type Message =
  | { type: 'changed' }
  /** From the tab that syncs: its status, and what it knows about records held back by a limit. */
  | { type: 'status'; sync: DeviceSyncStatus; held: number; newlyHeld: number }
  | { type: 'status?' }
  | { type: 'sync-now' }
  /** This account signed out in another tab: close, and show the signed-out app. */
  | { type: 'signed-out' }

/** How long sign-out waits for a last push before giving up on it. */
const SIGN_OUT_PUSH_TIMEOUT_MS = 5000
/** While records are held back by a plan limit, how often the server may be asked for room. */
const HELD_RECHECK_MS = 60_000
const UPLOAD_TOTAL_KEY = 'sync.uploadTotal'

function browserOnline(): OnlineMonitor {
  return {
    isOnline: () => navigator.onLine,
    subscribe(listener) {
      const on = () => listener(true)
      const off = () => listener(false)
      window.addEventListener('online', on)
      window.addEventListener('offline', off)
      return () => {
        window.removeEventListener('online', on)
        window.removeEventListener('offline', off)
      }
    }
  }
}

const toSync = (s: SyncStatus, upload: DeviceSyncStatus['upload']): DeviceSyncStatus => ({
  state: s.state,
  pending: s.pending,
  lastSyncedAt: s.lastSyncedAt,
  error: s.error,
  upload
})

export interface AccountPlatform extends PlatformApi {
  /** Stops syncing and closes the database (signing out, or switching account). */
  dispose(): void
}

export async function createAccountPlatform(user: {
  id: string
  email: string
  name: string
}): Promise<AccountPlatform> {
  const name = accountDatabaseName(user.id)
  const db = openLocalDatabase(name)
  let open = true
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(`ekagram:${name}`)
  // Late callbacks (a status update finishing after sign-out) must not post to the closed channel.
  const post = (message: Message) => {
    if (open) channel?.postMessage(message)
  }

  const dataListeners = new Set<() => void>()
  const statusListeners = new Set<(status: AccountStatus) => void>()
  let engine: SyncEngine | null = null

  const store = createLocalStore(db, {
    syncing: true,
    onWrite: () => {
      // The leader pushes it soon; other tabs reload what they show.
      engine?.notifyChange()
      post({ type: 'changed' })
    }
  })
  const stopReminders = startReminders(() => store.events.getAll(), name)
  await store.purgeExpiredTombstones()
  const { timer, settings, settingsChanged, dispose: disposeTimer } = await createTimer(store, user.id)

  const api = createApiClient({ baseUrl: API_URL, credentials: 'include' })
  const storage = createIndexedDbSyncStorage(db, {
    isOpen: () => open,
    onRemoteChanges: () => {
      settingsChanged()
      for (const listener of dataListeners) listener()
      post({ type: 'changed' })
    }
  })

  // ---- status shown in Settings → Account (the leader's sync status, in every tab)
  let sync: DeviceSyncStatus = { state: 'stopped', pending: 0, lastSyncedAt: null, error: null, upload: null }
  let deletionScheduledFor: string | null = null
  let entitlements: Entitlements | null = null
  let held = 0
  /** Records held back for the first time this session (the UI announces increases once). */
  let newlyHeld = 0
  const everHeld = new Set<string>()

  const status = (): AccountStatus => ({
    user: { ...user, deletionScheduledFor },
    sync,
    choice: null,
    plan: { entitlements, held, newlyHeld }
  })
  const emit = () => {
    for (const listener of statusListeners) listener(status())
  }
  const refreshHeld = async () => {
    held = Object.values(await store.heldCounts()).reduce((a, b) => a + (b ?? 0), 0)
  }
  await refreshHeld()
  const broadcastStatus = () => post({ type: 'status', sync, held, newlyHeld })

  /** The first upload's size (local data adopted at sign-in), for the progress bar; kept in memory so
   *  status updates stay synchronous, and re-read when another tab may have adopted data. */
  let uploadTotal: number | null = null
  const readUploadTotal = async () => {
    uploadTotal = ((await db.kv.get(UPLOAD_TOTAL_KEY))?.value as number | undefined) ?? null
  }
  await readUploadTotal()

  // ---- account requests (cookie session)
  type Outcome<T> = { ok: true; value: T } | { ok: false; reason: AccountFailure }
  async function call<T>(request: () => Promise<{ data?: unknown; response: Response }>): Promise<Outcome<T>> {
    try {
      const { data, response } = await request()
      if (response.ok) return { ok: true, value: data as T }
      // A 401 here means the session is gone: let the engine find out too, so Settings asks to sign in.
      if (response.status === 401) {
        void engine?.syncNow()
        return { ok: false, reason: 'session_expired' }
      }
      return { ok: false, reason: statusFailure(response.status) }
    } catch {
      return { ok: false, reason: 'offline' }
    }
  }

  let entitlementsFetchedAt = 0
  let entitlementsFetch: Promise<void> | null = null
  /** The plan's limits and use, then uploads held records there's room for. Unless forced, at most
   *  once per HELD_RECHECK_MS, so a refusal can't turn into a loop. */
  function refreshEntitlements(force = false): Promise<void> {
    if (entitlementsFetch) return entitlementsFetch
    if (!force && Date.now() - entitlementsFetchedAt < HELD_RECHECK_MS) return Promise.resolve()
    entitlementsFetchedAt = Date.now()
    entitlementsFetch = (async () => {
      const result = await call<Entitlements>(() => api.GET('/me/entitlements'))
      if (!result.ok || !open) return
      entitlements = result.value
      const room: Partial<Record<DeletableSyncEntity, number | null>> = {}
      for (const entity of Object.keys(await store.heldCounts()) as DeletableSyncEntity[]) {
        const key = ENTITY_LIMITS[entity]
        const limit = key ? entitlements.limits[key] : null
        room[entity] = typeof limit === 'number' ? Math.max(0, limit - (entitlements.usage[key!] ?? 0)) : null
      }
      if ((await store.requeueHeld(room)) > 0) engine?.notifyChange()
      await refreshHeld()
      emit()
    })().finally(() => {
      entitlementsFetch = null
    })
    return entitlementsFetch
  }

  /** One plan read soon after a refusal (#140); see createRefusalRecheck. */
  const recheck = createRefusalRecheck({
    lastReadAt: () => entitlementsFetchedAt,
    inFlight: () => entitlementsFetch,
    read: () => {
      if (open) void refreshEntitlements(true)
    }
  })

  async function refreshAccount() {
    const [me] = await Promise.all([
      call<{ deletionScheduledFor: string | null }>(() => api.GET('/me')),
      refreshEntitlements(true)
    ])
    if (me.ok && open) {
      deletionScheduledFor = me.value.deletionScheduledFor
      emit()
    }
  }

  // ---- the sync engine, in one tab at a time
  async function lead(): Promise<void> {
    const leader = new SyncEngine({
      storage,
      transport: createHttpTransport(api),
      online: browserOnline()
    })
    // Synchronous, so statuses apply in the order the engine reports them.
    leader.onStatus((s) => {
      if (!open) return
      const recovered = s.state === 'idle' && sync.state !== 'idle' && sync.state !== 'syncing'
      // The first upload is done once nothing is pending after a successful sync.
      if (s.state === 'idle' && s.pending === 0 && uploadTotal !== null) {
        uploadTotal = null
        db.kv.delete(UPLOAD_TOTAL_KEY).catch((err) => console.error('Could not clear the upload size', err))
      }
      sync = toSync(s, uploadTotal ? { total: uploadTotal, remaining: Math.min(s.pending, uploadTotal) } : null)
      broadcastStatus()
      if (recovered) void refreshAccount()
      else if (s.state === 'idle' && held > 0) void refreshEntitlements()
      emit()
    })
    leader.onDropped(({ mutation, reason }) => {
      if (reason !== 'limit_reached' || mutation.op !== 'upsert' || mutation.entity === 'setting') return
      const id = (mutation.data as { id: string }).id
      void store.hold(mutation.entity, id).then(async () => {
        const key = `${mutation.entity}:${id}`
        if (!everHeld.has(key)) {
          everHeld.add(key)
          newlyHeld++
          // A record held for the first time changes the plan's use: read it again soon. (An edit to a
          // record already held is refused too, every time; that mustn't keep asking.)
          recheck.schedule()
        }
        await refreshHeld()
        broadcastStatus()
        emit()
      })
    })
    engine = leader
    leader.start()
  }

  // The lock is held for as long as this tab leads (until it closes or signs out); the next tab in
  // line takes over then. Without Web Locks (old browsers), every tab syncs: mutation ids make that
  // safe, just wasteful.
  let releaseLead: (() => void) | null = null
  if (typeof navigator !== 'undefined' && navigator.locks) {
    void navigator.locks.request(`ekagram-sync:${name}`, async () => {
      // The tab that held the lock may have signed out and deleted the database meanwhile.
      if (!open || !(await Dexie.exists(name))) return
      await new Promise<void>((resolve) => {
        releaseLead = resolve
        void lead()
      })
    })
  } else {
    void lead()
  }

  channel?.addEventListener('message', (event: MessageEvent<Message>) => {
    const message = event.data
    if (message.type === 'changed') {
      // Another tab wrote (the leader pushes it) or pulled (this tab reloads what it shows).
      engine?.notifyChange()
      settingsChanged()
      if (engine) void readUploadTotal()
      for (const listener of dataListeners) listener()
    } else if (message.type === 'status' && !engine) {
      ;({ sync, held, newlyHeld } = message)
      emit()
    } else if (message.type === 'status?' && engine) {
      broadcastStatus()
    } else if (message.type === 'sync-now') {
      void engine?.syncNow()
    } else if (message.type === 'signed-out') {
      dispose()
      window.location.reload()
    }
  })
  post({ type: 'status?' })
  void refreshAccount()

  /** Stops syncing and closes the database. `keepLock` holds on to leading until the caller is done
   *  (signing out: until the database is deleted, so no other tab starts syncing on it). */
  function dispose({ keepLock = false } = {}) {
    recheck.cancel()
    stopReminders()
    if (!open) return
    open = false
    engine?.stop()
    engine = null
    if (!keepLock) releaseLead?.()
    disposeTimer()
    channel?.close()
    db.close()
  }

  const accountResult = <T>(result: Outcome<T>) => (result.ok ? { ok: true as const } : result)

  return {
    capabilities: { ...webCapabilities, accounts: true },
    app: webApp,
    catalog: webCatalog,
    // One window per tab: other tabs' changes arrive through data.onChanged.
    tasks: { ...store.tasks, onChanged: () => () => {} },
    settings,
    sessions: { getAll: () => store.sessions.getAll() },
    projects: store.projects,
    filters: store.filters,
    // One window per tab: other tabs' changes arrive through data.onChanged.
    notes: { ...store.notes, onChanged: () => () => {} },
    events: { ...store.events, onChanged: () => () => {} },
    askNotificationPermission: askForReminderNotifications,
    onboarding: browserOnboarding,
    timer,
    data: {
      onChanged(callback) {
        dataListeners.add(callback)
        return () => {
          dataListeners.delete(callback)
        }
      }
    },
    windows: webWindows,
    ...webFiles(db, store, true),
    ai: {
      async status() {
        const result = await call<AiStatus>(() => api.GET('/ai/status'))
        return result.ok ? { ok: true, status: result.value } : result
      },
      async giveConsent(providers) {
        return accountResult(
          await call<null>(() => api.POST('/ai/consent', { body: { version: AI_CONSENT_VERSION as never, providers } }))
        )
      },
      async chat(subject) {
        const result = await call<AiChat>(() => api.GET('/ai/chats/{kind}/{id}', { params: { path: subject } }))
        return result.ok ? { ok: true, chat: result.value } : result
      },
      async clearChat(subject) {
        return accountResult(await call<null>(() => api.DELETE('/ai/chats/{kind}/{id}', { params: { path: subject } })))
      },
      async clearAllChats() {
        return accountResult(await call<null>(() => api.DELETE('/ai/chats')))
      },
      async run(feature, input, options = {}) {
        const result = await runAiFeature({ apiUrl: API_URL, credentials: 'include', feature, input, ...options })
        // As for any account request: the engine finds out too, so Settings asks to sign in.
        if (!result.ok && result.reason === 'session_expired') void engine?.syncNow()
        return result
      },
      async withdrawConsent() {
        return accountResult(await call<null>(() => api.DELETE('/ai/consent')))
      }
    },
    account: {
      getStatus: async () => status(),
      onStatus(listener) {
        statusListeners.add(listener)
        return () => {
          statusListeners.delete(listener)
        }
      },

      /** Signing in again after the session expired (Settings shows the form then). */
      async signIn(input) {
        const result = await auth.signIn(input.email, input.password)
        if (!result.ok) return { ok: false, reason: result.reason }
        const session = await useSession.getState().refresh()
        if (session.ok && session.value && session.value.id !== user.id) {
          // Another account: its data is in its own database. Start over in it.
          window.location.assign('/')
          return { ok: true }
        }
        if (engine) void engine.syncNow()
        else post({ type: 'sync-now' })
        void refreshAccount()
        return { ok: true }
      },
      providers: async () => ({ google: false }),
      signInWithGoogle: unavailable('Google sign-in from Settings'),
      cancelGoogleSignIn: async () => {},
      completeSignIn: unavailable('Choosing what to do with local data from Settings'),
      cancelSignIn: async () => {},
      signUp: unavailable('Creating another account from Settings'),

      /**
       * Pushes what it can, ends the session, and removes the account's copy from this browser, but
       * only once nothing is left unsynced: changes that couldn't be pushed stay until this account
       * signs in here again.
       */
      async signOut() {
        // Push what's pending first, if the server answers quickly (in whichever tab syncs).
        let timer: ReturnType<typeof setTimeout> | undefined
        const pushed = engine ? engine.syncNow() : (post({ type: 'sync-now' }), new Promise((r) => setTimeout(r, 2000)))
        await Promise.race([
          pushed,
          new Promise((resolve) => (timer = setTimeout(resolve, SIGN_OUT_PUSH_TIMEOUT_MS)))
        ]).finally(() => clearTimeout(timer))

        // The server first: a sign-out that didn't happen must not look like one that did (and must
        // not remove anything). 401: the session had already ended.
        const ended = await auth.signOut()
        if (!ended.ok && ended.reason !== 'invalid_credentials') throw new Error(ended.reason)
        // Signed out on the server: a browser reopened from here on (offline too) mustn't open this account.
        useSession.getState().stopRemembering()

        const pending = await storage.outboxSize()
        // Other tabs close their copy before it's deleted, and none takes over syncing it.
        post({ type: 'signed-out' })
        dispose({ keepLock: true })
        // A timer left running mustn't finish (and log a session) on this account's next visit.
        savedTimer(user.id).clear()
        try {
          if (pending === 0) await deleteAccountData(user.id)
        } finally {
          releaseLead?.()
          // Only now does the page show the signed-out app (which reloads it).
          useSession.getState().forget()
        }
      },

      syncNow: async () => {
        if (engine) await engine.syncNow()
        else post({ type: 'sync-now' })
      },

      /** Downloads everything the account holds, as one JSON file (GDPR). */
      async exportData() {
        const result = await call<unknown>(() => api.GET('/me/export'))
        if (!result.ok) return { success: false, error: result.reason }
        const file = `ekagram-account-${todayIso()}.json`
        download(file, JSON.stringify(result.value, null, 2), 'application/json')
        return { success: true, paths: [file] }
      },

      async listDevices() {
        const result = await call<never[]>(() => api.GET('/me/sessions'))
        return result.ok ? { ok: true, devices: result.value } : result
      },

      async revokeDevice(id) {
        const result = await call<null>(() => api.DELETE('/me/sessions/{id}', { params: { path: { id } } }))
        // Already gone is what was asked for.
        if (!result.ok && result.reason === 'unavailable') return { ok: true }
        return accountResult(result)
      },

      async calendar() {
        const result = await call<CalendarConnection>(() => api.GET('/calendar/google'))
        return result.ok ? { ok: true, connection: result.value } : result
      },

      // Google's consent page opens in this tab, and hands its answer back to this page, which
      // finishes with finishCalendar.
      async connectCalendar() {
        const back = new URL(window.location.href)
        for (const key of ['calendar', 'calendar_state', 'calendar_code']) back.searchParams.delete(key)
        const result = await call<CalendarConnectStart>(() =>
          api.POST('/calendar/google/connect', { body: { returnTo: back.toString() } })
        )
        if (!result.ok) return result
        window.location.assign(result.value.url)
        return { ok: true, outcome: 'redirected' }
      },

      async cancelConnectCalendar() {},

      async finishCalendar(state, code) {
        const result = await call<CalendarFinishResult>(() =>
          api.POST('/calendar/google/finish', { body: { state, code } })
        )
        return result.ok ? { ok: true, outcome: result.value.outcome } : result
      },

      async syncCalendar() {
        return accountResult(await call<null>(() => api.POST('/calendar/google/sync')))
      },

      async disconnectCalendar() {
        return accountResult(await call<null>(() => api.DELETE('/calendar/google')))
      },

      async requestDeletion() {
        const result = await call<{ deletionScheduledFor: string }>(() => api.POST('/me/deletion'))
        if (result.ok) {
          deletionScheduledFor = result.value.deletionScheduledFor
          emit()
        }
        return accountResult(result)
      },

      async cancelDeletion() {
        const result = await call<null>(() => api.DELETE('/me/deletion'))
        if (result.ok) {
          deletionScheduledFor = null
          emit()
        }
        return accountResult(result)
      },

      refresh: () => refreshAccount()
    },
    dispose
  }
}

/** Removes an account's copy from this browser (after signing out with nothing left to push). */
export async function deleteAccountData(userId: string): Promise<void> {
  const db = openLocalDatabase(accountDatabaseName(userId))
  await db.delete()
}

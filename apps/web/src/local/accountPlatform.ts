import type {
  AccountFailure,
  AccountStatus,
  DeletableSyncEntity,
  DeviceSyncStatus,
  Entitlements
} from '@ekagram/contract'
import { ENTITY_LIMITS } from '@ekagram/contract/limits'
import { statusFailure } from '@ekagram/contract/auth'
import { createApiClient } from '@ekagram/api-client'
import { SyncEngine, createHttpTransport, type OnlineMonitor, type SyncStatus } from '@ekagram/sync-client'
import type { PlatformApi } from '@ekagram/ui'
import { auth, useSession } from '../auth/session'
import { API_URL } from '../config'
import { browserOnboarding, createTimer, unavailable } from './common'
import { accountDatabaseName, openLocalDatabase } from './db'
import { createLocalStore } from './store'
import { createIndexedDbSyncStorage } from './syncStorage'

// PlatformApi for a signed-in browser (#124): the account's copy in its own IndexedDB database
// (ekagram-<userId>), every write queued for sync, and the sync engine pushing and pulling against
// the API with the session cookie. The web counterpart of the desktop's remote mode.
//
// Tabs: each tab has its own store and timer, but only one runs the sync engine (a Web Lock picks
// it). The others pass their changes to it, and it tells them the sync status, over a BroadcastChannel.

type Message =
  { type: 'changed' } | { type: 'status'; sync: DeviceSyncStatus } | { type: 'status?' } | { type: 'sync-now' }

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
  await store.purgeExpiredTombstones()
  const { timer, settings, settingsChanged, dispose: disposeTimer } = await createTimer(store)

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

  async function uploadProgress(pending: number): Promise<DeviceSyncStatus['upload']> {
    const total = (await db.kv.get(UPLOAD_TOTAL_KEY))?.value as number | undefined
    return total ? { total, remaining: Math.min(pending, total) } : null
  }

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
    leader.onStatus((s) => {
      void (async () => {
        const recovered = s.state === 'idle' && sync.state !== 'idle' && sync.state !== 'syncing'
        // The first upload (local data adopted at sign-in) is done once nothing is pending.
        if (s.state === 'idle' && s.pending === 0) await db.kv.delete(UPLOAD_TOTAL_KEY)
        sync = toSync(s, await uploadProgress(s.pending))
        post({ type: 'status', sync })
        if (recovered) void refreshAccount()
        else if (s.state === 'idle' && held > 0) void refreshEntitlements()
        emit()
      })()
    })
    leader.onDropped(({ mutation, reason }) => {
      if (reason !== 'limit_reached' || mutation.op !== 'upsert' || mutation.entity === 'setting') return
      const id = (mutation.data as { id: string }).id
      void store.hold(mutation.entity, id).then(async () => {
        const key = `${mutation.entity}:${id}`
        if (!everHeld.has(key)) {
          everHeld.add(key)
          newlyHeld++
        }
        await refreshHeld()
        void refreshEntitlements()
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
    void navigator.locks.request(
      `ekagram-sync:${name}`,
      () =>
        new Promise<void>((resolve) => {
          if (!open) return resolve()
          releaseLead = resolve
          void lead()
        })
    )
  } else {
    void lead()
  }

  channel?.addEventListener('message', (event: MessageEvent<Message>) => {
    const message = event.data
    if (message.type === 'changed') {
      // Another tab wrote (the leader pushes it) or pulled (this tab reloads what it shows).
      engine?.notifyChange()
      settingsChanged()
      for (const listener of dataListeners) listener()
    } else if (message.type === 'status' && !engine) {
      sync = message.sync
      emit()
    } else if (message.type === 'status?' && engine) {
      post({ type: 'status', sync })
    } else if (message.type === 'sync-now') {
      void engine?.syncNow()
    }
  })
  post({ type: 'status?' })
  void refreshAccount()

  function dispose() {
    if (!open) return
    open = false
    engine?.stop()
    engine = null
    releaseLead?.()
    disposeTimer()
    channel?.close()
    db.close()
  }

  const accountResult = <T>(result: Outcome<T>) => (result.ok ? { ok: true as const } : result)

  return {
    capabilities: {
      windows: false,
      globalShortcuts: false,
      fileBackup: false,
      dataExport: false,
      accounts: true,
      signOutKeepsData: false
    },
    tasks: store.tasks,
    settings,
    sessions: { getAll: () => store.sessions.getAll() },
    projects: store.projects,
    filters: store.filters,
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
    windows: { openFocus: unavailable('Focus window'), openMini: unavailable('Mini window') },
    backup: { export: unavailable('Backup'), import: unavailable('Backup') },
    dataExport: { run: unavailable('Export') },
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
        if (engine) {
          let timer: ReturnType<typeof setTimeout> | undefined
          await Promise.race([
            engine.syncNow(),
            new Promise((resolve) => (timer = setTimeout(resolve, SIGN_OUT_PUSH_TIMEOUT_MS)))
          ]).finally(() => clearTimeout(timer))
        }
        const pending = open ? await storage.outboxSize() : 0
        await useSession.getState().signOut()
        dispose()
        if (pending === 0) await deleteAccountData(user.id)
      },

      syncNow: async () => {
        if (engine) await engine.syncNow()
        else post({ type: 'sync-now' })
      },

      /** Downloads everything the account holds, as one JSON file (GDPR). */
      async exportData() {
        const result = await call<unknown>(() => api.GET('/me/export'))
        if (!result.ok) return { success: false, error: result.reason }
        const file = `ekagram-account-${new Date().toISOString().slice(0, 10)}.json`
        const url = URL.createObjectURL(new Blob([JSON.stringify(result.value, null, 2)], { type: 'application/json' }))
        const link = Object.assign(document.createElement('a'), { href: url, download: file })
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 10_000)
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

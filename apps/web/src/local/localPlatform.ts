import type { Settings } from '@ekagram/contract'
import { TimerHost } from '@ekagram/core'
import type { PlatformApi } from '@ekagram/ui'
import { openLocalDatabase } from './db'
import { createLocalStore } from './store'

// PlatformApi for using Ekagram in the browser without an account (#125): data in IndexedDB, the
// timer in the page. Features this mode doesn't have are reported unavailable, so the UI hides them
// (backup and export files come in #127; accounts are the web app's own pages).
//
// One platform per page, kept for the page's lifetime: leaving the app (to sign in, say) and coming
// back must find the same timer still running and the UI's stores still subscribed to it.

/** Tells this app's other tabs that data changed, so they reload what they show. */
const CHANNEL = 'ekagram:data'

const unavailable = (what: string) => () => Promise.reject(new Error(`${what} isn't available in the browser yet`))

async function createLocalPlatform(): Promise<PlatformApi> {
  const db = openLocalDatabase()
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL)
  const store = createLocalStore(db, { onWrite: () => channel?.postMessage('changed') })
  await store.purgeExpiredTombstones()

  // The timer reads settings synchronously (TimerHost), so they're kept in memory: loaded now, and
  // refreshed on every save here and every change in another tab.
  let settings: Settings = await store.settings.get()
  channel?.addEventListener('message', () => {
    void store.settings.get().then((s) => (settings = s))
  })

  const timer = new TimerHost({
    getSettings: () => settings,
    incrementCompletedPomodoro: (taskId) => store.tasks.incrementCompletedPomodoro(taskId),
    addFocusSession: (focus) => store.sessions.add(focus),
    onError: (message, err) => console.error(message, err)
  })
  timer.init()

  const noAccount = unavailable('Signing in from Settings')

  return {
    capabilities: { windows: false, globalShortcuts: false, fileBackup: false, dataExport: false, accounts: false },
    tasks: store.tasks,
    settings: {
      get: () => store.settings.get(),
      save: async (next) => (settings = await store.settings.save(next))
    },
    sessions: { getAll: () => store.sessions.getAll() },
    projects: store.projects,
    filters: store.filters,
    onboarding: store.onboarding,
    timer: {
      getState: async () => timer.getState(),
      start: async (taskId) => timer.start(taskId),
      pause: async () => timer.pause(),
      resume: async () => timer.resume(),
      skip: () => timer.skip(),
      reset: async () => timer.reset(),
      onTick: (listener) => timer.onTick(listener),
      onSessionComplete: (listener) => timer.onSessionComplete(listener)
    },
    data: {
      onChanged(callback) {
        if (!channel) return () => {}
        const listener = () => callback()
        channel.addEventListener('message', listener)
        return () => channel.removeEventListener('message', listener)
      }
    },
    windows: { openFocus: unavailable('Focus window'), openMini: unavailable('Mini window') },
    backup: { export: unavailable('Backup'), import: unavailable('Backup') },
    dataExport: { run: unavailable('Export') },
    account: {
      getStatus: async () => ({ user: null, sync: null, choice: null, plan: null }),
      onStatus: () => () => {},
      signIn: noAccount,
      providers: async () => ({ google: false }),
      signInWithGoogle: noAccount,
      cancelGoogleSignIn: async () => {},
      completeSignIn: noAccount,
      cancelSignIn: async () => {},
      signUp: noAccount,
      signOut: async () => {},
      syncNow: async () => {},
      exportData: noAccount,
      listDevices: noAccount,
      revokeDevice: noAccount,
      requestDeletion: noAccount,
      cancelDeletion: noAccount,
      refresh: async () => {}
    }
  }
}

let opening: Promise<PlatformApi> | null = null

/** This page's local platform, opened on first use and then reused (a failure can be retried). */
export function localPlatform(): Promise<PlatformApi> {
  opening ??= createLocalPlatform().catch((err) => {
    opening = null
    throw err
  })
  return opening
}

import type { PlatformApi } from '@ekagram/ui'
import { openLocalDatabase } from './db'
import { createLocalStore } from './store'
import { createTimerHost } from './timerHost'

// PlatformApi for using Ekagram in the browser without an account (#125): data in IndexedDB, the
// timer in the page. Features this mode doesn't have are reported unavailable, so the UI hides them
// (backup and export files come in #127; accounts are the web app's own pages).

/** Tells this app's other tabs that data changed, so they reload what they show. */
const CHANNEL = 'ekagram:data'

const unavailable = (what: string) => () => Promise.reject(new Error(`${what} isn't available in the browser yet`))

export async function createLocalPlatform(): Promise<PlatformApi & { dispose(): void }> {
  const db = openLocalDatabase()
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL)
  const store = createLocalStore(db, { onWrite: () => channel?.postMessage('changed') })
  await store.purgeExpiredTombstones()

  const timer = createTimerHost({
    getSettings: () => store.settings.get(),
    recordFocus: async (focus) => {
      if (focus.taskId) await store.tasks.incrementCompletedPomodoro(focus.taskId)
      await store.sessions.add(focus)
    },
    onError: (err) => console.error('Timer failed to save a session', err)
  })

  const noAccount = unavailable('Signing in from Settings')

  return {
    capabilities: { windows: false, globalShortcuts: false, fileBackup: false, dataExport: false, accounts: false },
    tasks: store.tasks,
    settings: store.settings,
    sessions: { getAll: () => store.sessions.getAll() },
    projects: store.projects,
    filters: store.filters,
    onboarding: store.onboarding,
    timer,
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
    },
    dispose() {
      timer.dispose()
      channel?.close()
      db.close()
    }
  }
}

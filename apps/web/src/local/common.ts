import type { Settings } from '@ekagram/contract'
import type { PlatformApi } from '@ekagram/ui'
import { createBrowserTimer } from './browserTimer'
import { backUp, exportData, restore } from './files'
import { focusView } from './focusView'
import { openLocalDatabase, type LocalDatabase } from './db'
import { createLocalStore, type LocalStore } from './store'

// Pieces both web platforms share: signed out (localPlatform.ts) and signed in (accountPlatform.ts).

export const unavailable = (what: string) => () =>
  Promise.reject(new Error(`${what} isn't available in the browser yet`))

/**
 * The page's timer over this store (browserTimer.ts): one per browser and `scope` (local mode, or an
 * account), shared by its tabs and kept across reloads. It reads settings synchronously, so they're kept
 * in memory: loaded now, refreshed on every save here and whenever `settingsChanged` is called (another
 * tab, or a pull).
 */
export async function createTimer(store: LocalStore, scope: string) {
  let settings: Settings = await store.settings.get()
  const { timer, dispose } = createBrowserTimer({
    scope,
    getSettings: () => settings,
    incrementCompletedPomodoro: (taskId) => store.tasks.incrementCompletedPomodoro(taskId),
    addFocusSession: (focus) => store.sessions.add(focus)
  })
  const settingsApi: PlatformApi['settings'] = {
    get: () => store.settings.get(),
    save: async (next) => (settings = await store.settings.save(next))
  }
  return {
    timer: {
      ...timer,
      // "Open the focus view when a session starts": a start is a click, so full screen is allowed.
      start: async (taskId: string | null, eventId: string | null = null) => {
        await timer.start(taskId, eventId)
        if (settings.autoOpenFocusWindow) void focusView.open()
      }
    },
    settings: settingsApi,
    settingsChanged: () => void store.settings.get().then((s) => (settings = s)),
    dispose
  }
}

/** What a browser has instead of the desktop's windows, file dialogs and folders (#127). */
export const webCapabilities = {
  windows: false,
  globalShortcuts: false,
  focusMode: true,
  browser: true,
  fileBackup: true,
  dataExport: true,
  signOutKeepsData: false
}

/** The focus view in the page; there's no separate mini window on the web. */
export const webWindows: PlatformApi['windows'] = {
  openFocus: () => focusView.open(),
  closeFocus: () => focusView.close(),
  openMini: unavailable('The mini window')
}

/**
 * Backups and exports as downloads, restores as uploads. Signed out, a restore replaces this browser's
 * data; signed in, it's merged into the account (`adopt`). Either way the page then reloads, as the
 * desktop relaunches, so every screen shows what was restored.
 */
export function webFiles(db: LocalDatabase, store: LocalStore, signedIn: boolean, replaced?: () => void) {
  const backup: PlatformApi['backup'] = {
    export: () => backUp(db),
    async import() {
      const result = await restore(
        db,
        { replace: !signedIn, adopt: (from) => store.adopt(from, { deletions: true }) },
        () => openLocalDatabase(`ekagram-restore-${crypto.randomUUID()}`)
      )
      if (result.success) {
        // Signed out the data was replaced under every tab: they start over too. (Signed in, the merge
        // went through the store, which tells them as for any change.)
        if (!signedIn) replaced?.()
        window.location.reload()
      }
      return result
    }
  }
  const dataExport: PlatformApi['dataExport'] = { run: (format) => exportData(store, format) }
  return { backup, dataExport }
}

let browserStore: LocalStore | null = null
const browserLocal = () => (browserStore ??= createLocalStore(openLocalDatabase()))

/** Whether this browser has seen the walkthrough: a fact about the browser, not about an account, so
 *  it's kept in the browser's own database whichever account (or none) is in use. */
export const browserOnboarding: PlatformApi['onboarding'] = {
  getCompleted: () => browserLocal().onboarding.getCompleted(),
  complete: () => browserLocal().onboarding.complete()
}

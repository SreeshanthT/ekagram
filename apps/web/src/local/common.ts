import type { Settings } from '@ekagram/contract'
import type { PlatformApi } from '@ekagram/ui'
import { createBrowserTimer } from './browserTimer'
import { openLocalDatabase } from './db'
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
    timer: timer as PlatformApi['timer'],
    settings: settingsApi,
    settingsChanged: () => void store.settings.get().then((s) => (settings = s)),
    dispose
  }
}

let browserStore: LocalStore | null = null
const browserLocal = () => (browserStore ??= createLocalStore(openLocalDatabase()))

/** Whether this browser has seen the walkthrough: a fact about the browser, not about an account, so
 *  it's kept in the browser's own database whichever account (or none) is in use. */
export const browserOnboarding: PlatformApi['onboarding'] = {
  getCompleted: () => browserLocal().onboarding.getCompleted(),
  complete: () => browserLocal().onboarding.complete()
}

import type { Settings } from '@ekagram/contract'
import { TimerHost } from '@ekagram/core'
import type { PlatformApi } from '@ekagram/ui'
import { openLocalDatabase } from './db'
import type { LocalStore } from './store'

// Pieces both web platforms share: signed out (localPlatform.ts) and signed in (accountPlatform.ts).

export const unavailable = (what: string) => () =>
  Promise.reject(new Error(`${what} isn't available in the browser yet`))

/**
 * The page's timer: TimerHost (@ekagram/core, the desktop's too) over this store. It reads settings
 * synchronously, so they're kept in memory: loaded now, refreshed on every save here and whenever
 * `settingsChanged` is called (another tab, or a pull).
 */
export async function createTimer(store: LocalStore) {
  let settings: Settings = await store.settings.get()
  const host = new TimerHost({
    getSettings: () => settings,
    incrementCompletedPomodoro: (taskId) => store.tasks.incrementCompletedPomodoro(taskId),
    addFocusSession: (focus) => store.sessions.add(focus),
    onError: (message, err) => console.error(message, err)
  })
  host.init()

  const timer: PlatformApi['timer'] = {
    getState: async () => host.getState(),
    start: async (taskId) => host.start(taskId),
    pause: async () => host.pause(),
    resume: async () => host.resume(),
    skip: () => host.skip(),
    reset: async () => host.reset(),
    onTick: (listener) => host.onTick(listener),
    onSessionComplete: (listener) => host.onSessionComplete(listener)
  }
  const settingsApi: PlatformApi['settings'] = {
    get: () => store.settings.get(),
    save: async (next) => (settings = await store.settings.save(next))
  }
  return {
    timer,
    settings: settingsApi,
    settingsChanged: () => void store.settings.get().then((s) => (settings = s)),
    dispose: () => host.dispose()
  }
}

/** Whether this browser has seen the walkthrough: a fact about the browser, not about an account, so
 *  it's kept in the browser's own database whichever account (or none) is in use. */
export const browserOnboarding: PlatformApi['onboarding'] = {
  async getCompleted() {
    const db = openLocalDatabase()
    try {
      return (await db.kv.get('onboardingCompleted'))?.value === true
    } finally {
      db.close()
    }
  },
  async complete() {
    const db = openLocalDatabase()
    try {
      await db.kv.put({ key: 'onboardingCompleted', value: true })
    } finally {
      db.close()
    }
  }
}

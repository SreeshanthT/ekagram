import type { PlatformApi } from '@ekagram/ui'
import { webApp } from '../webApp'
import { webCatalog } from '../webCatalog'
import { createTimer, unavailable, webCapabilities, webFiles, webWindows } from './common'
import { openLocalDatabase } from './db'
import { createLocalStore } from './store'
import { askForReminderNotifications, startReminders } from './reminders'

// PlatformApi for using Ekagram in the browser without an account (#125): data in IndexedDB, the
// timer in the page. Features this mode doesn't have are reported unavailable, so the UI hides them
// (backup and export files come in #127; accounts are the web app's own pages).
//
// One platform per page, kept for the page's lifetime: leaving the app (to sign in, say) and coming
// back must find the same timer still running and the UI's stores still subscribed to it.

/** Tells this app's other tabs that data changed, so they reload what they show. */
const CHANNEL = 'ekagram:data'

async function createLocalPlatform(): Promise<PlatformApi> {
  const db = openLocalDatabase()
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL)
  const store = createLocalStore(db, { onWrite: () => channel?.postMessage('changed') })
  // For the page's lifetime, like the platform itself.
  startReminders(() => store.events.getAll(), 'local')
  await store.purgeExpiredTombstones()

  const { timer, settings, settingsChanged } = await createTimer(store, 'local')
  channel?.addEventListener('message', (event: MessageEvent<string>) => {
    // Another tab restored a backup: everything here is out of date, so start over from it.
    if (event.data === 'reload') window.location.reload()
    else settingsChanged()
  })

  const noAccount = unavailable('Signing in from Settings')

  return {
    capabilities: { ...webCapabilities, accounts: false },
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
    windows: webWindows,
    app: webApp,
    catalog: webCatalog,
    ...webFiles(db, store, false, () => channel?.postMessage('reload')),
    // AI needs an account (ADR 0008).
    ai: {
      status: noAccount,
      giveConsent: noAccount,
      withdrawConsent: noAccount,
      chat: noAccount,
      clearChat: noAccount,
      clearAllChats: noAccount,
      run: async () => ({ ok: false, reason: 'session_expired', partial: '' })
    },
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
      calendar: noAccount,
      connectCalendar: noAccount,
      cancelConnectCalendar: async () => {},
      disconnectCalendar: noAccount,
      syncCalendar: noAccount,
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

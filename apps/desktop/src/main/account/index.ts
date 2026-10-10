import { app, net, powerMonitor, shell } from 'electron'
import { mkdirSync } from 'fs'
import { join } from 'path'
import { createApiClient } from '@ekagram/api-client'
import { createHttpTransport, type OnlineMonitor } from '@ekagram/sync-client'
import {
  backupDatabaseTo,
  countLocalRecords,
  disableSync,
  enableSync,
  getSyncAccountEmail,
  getSyncAccountId,
  setSyncAccountEmail,
  getUploadTotal,
  hasLocalData,
  heldCounts,
  holdRecord,
  isSyncEnabled,
  releaseSyncAccount,
  requeueHeld,
  resetLocalData,
  setUploadTotal,
  setLocalChangeListener
} from '../db'
import { log } from '../logger'
import { createSqliteSyncStorage } from '../sync/storage'
import { broadcast } from '../windowManager'
import { AccountService } from './accountService'
import { createAuthApi } from './authApi'
import { createAccountApi } from './accountApi'
import { googleSignIn } from './googleSignIn'
import { clearSession, loadSession, saveSession } from './tokenStore'

/**
 * Where the Ekagram API is. Local development by default (`npm run stack:up`); set EKAGRAM_API_URL
 * to point elsewhere. TODO(#109): the production URL once the API is deployed.
 */
export const API_URL = (process.env.EKAGRAM_API_URL ?? 'http://localhost:3000').replace(/\/+$/, '')

/** Electron's view of connectivity, polled (it has no change event) and re-checked on wake. */
function electronOnlineMonitor(): OnlineMonitor {
  return {
    isOnline: () => net.isOnline(),
    subscribe(listener) {
      let last = net.isOnline()
      const check = () => {
        const now = net.isOnline()
        if (now !== last) listener((last = now))
      }
      const timer = setInterval(check, 10_000)
      const onResume = () => {
        last = net.isOnline()
        listener(last)
      }
      powerMonitor.on('resume', onResume)
      return () => {
        clearInterval(timer)
        powerMonitor.off('resume', onResume)
      }
    }
  }
}

/** One data:changed broadcast for a burst of pulled pages, not one per page (each makes the window
 *  reload every store). */
function coalesced(fn: () => void, ms = 300): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  return () => {
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      fn()
    }, ms)
  }
}

/** A snapshot of the database taken before first syncing, in userData/backups (restorable from
 *  Settings → Data like any backup). */
function backupBeforeSync(): string {
  const dir = join(app.getPath('userData'), 'backups')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `before-sync-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`)
  backupDatabaseTo(path)
  return path
}

let service: AccountService | null = null

/** The app's account service, created on first use (after the database is open). */
export function accountService(): AccountService {
  service ??= new AccountService({
    auth: createAuthApi(API_URL),
    accountApi: (token) => createAccountApi(API_URL, token),
    googleSignIn: (signal) => googleSignIn({ apiUrl: API_URL, openExternal: (url) => shell.openExternal(url), signal }),
    openExternal: (url) => shell.openExternal(url),
    providers: async () => {
      const { data } = await createApiClient({ baseUrl: API_URL, signal: AbortSignal.timeout(5000) }).GET(
        '/desktop-sign-in/providers'
      )
      return data ?? { google: false }
    },
    session: { load: loadSession, save: saveSession, clear: clearSession },
    db: {
      isSyncEnabled,
      enableSync,
      disableSync,
      getSyncAccountEmail,
      getSyncAccountId,
      setSyncAccountEmail,
      countLocalRecords,
      hasLocalData,
      resetLocalData,
      releaseSyncAccount,
      getUploadTotal,
      setUploadTotal,
      setLocalChangeListener,
      holdRecord,
      heldCounts,
      requeueHeld
    },
    backup: backupBeforeSync,
    // Records pulled from the server: every window reloads what it shows.
    storage: createSqliteSyncStorage(coalesced(() => broadcast('data:changed', null))),
    transport: (token) =>
      createHttpTransport(
        createApiClient({
          baseUrl: API_URL,
          fetch: (request: Request) => {
            const current = token()
            if (current) request.headers.set('authorization', `Bearer ${current}`)
            return fetch(request)
          }
        })
      ),
    online: electronOnlineMonitor(),
    onStatus: (status) => broadcast('account:status', status),
    onLocalDataReplaced: () => broadcast('data:changed', null),
    onDropped: ({ mutation, reason }) =>
      reason === 'limit_reached'
        ? log.info(`Keeping a ${mutation.entity} on this computer only: the plan's limit is reached`)
        : log.warn(`Sync dropped a ${mutation.entity} change the server won't take (${reason})`),
    onSessionNotSaved: (err) => log.warn('Could not save the session; it lasts for this run only', err),
    onBackupFailed: (err) => log.error('Backup before first sync failed; nothing was changed', err)
  })
  return service
}

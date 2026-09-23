import { ipcMain } from 'electron'
import type { CalendarSyncResult } from '@shared/types'
import { getTasks } from '../db'
import { broadcast } from '../windowManager'
import { connectCalendar, disconnectCalendar, getCalendarStatus, syncNow } from '../calendar/syncEngine'
import { log } from '../logger'

const SYNC_INTERVAL_MS = 15 * 60 * 1000
let syncTimer: NodeJS.Timeout | null = null

async function runSyncAndBroadcast(): Promise<CalendarSyncResult> {
  const result = await syncNow()
  broadcast('calendar:changed', result.status)
  if (result.pushed > 0 || result.pulled > 0) broadcast('tasks:changed', getTasks())
  return result
}

function startPeriodicSync(): void {
  if (syncTimer) return
  syncTimer = setInterval(() => {
    runSyncAndBroadcast().catch((err) => log.error('Periodic calendar sync failed', err))
  }, SYNC_INTERVAL_MS)
  syncTimer.unref()
}

function stopPeriodicSync(): void {
  if (syncTimer) {
    clearInterval(syncTimer)
    syncTimer = null
  }
}

export function registerCalendarHandlers(): void {
  ipcMain.handle('calendar:getStatus', () => getCalendarStatus())

  ipcMain.handle('calendar:connect', async () => {
    const status = await connectCalendar()
    broadcast('calendar:changed', status)
    startPeriodicSync()
    // Fire the first sync in the background rather than blocking this call on it - the renderer
    // already gets a "connected" result immediately, and calendar:changed broadcasts as data lands.
    runSyncAndBroadcast().catch((err) => log.error('Initial calendar sync after connect failed', err))
    return status
  })

  ipcMain.handle('calendar:disconnect', async () => {
    stopPeriodicSync()
    const status = await disconnectCalendar()
    broadcast('calendar:changed', status)
    broadcast('tasks:changed', getTasks())
    return status
  })

  ipcMain.handle('calendar:syncNow', () => runSyncAndBroadcast())
}

/** Called once at app startup - resumes periodic sync if a previous session left it connected. */
export function resumeCalendarSyncIfConnected(): void {
  getCalendarStatus()
    .then((status) => {
      if (status.connected) startPeriodicSync()
    })
    .catch((err) => log.error('Failed to check calendar connection status at startup', err))
}

import type { CalendarStatus, CalendarSyncResult } from '@shared/types'
import {
  clearAllCalendarEventIds,
  clearCalendarAuth,
  clearCalendarSyncState,
  clearPendingCalendarDeletes,
  createTaskFromCalendar,
  getCalendarAuth,
  getCalendarSyncState,
  getPendingCalendarDeletes,
  getTasks,
  pullDeleteTask,
  saveCalendarAuth,
  saveCalendarSyncState,
  updateTask,
  type StoredCalendarAuth
} from '../db'
import { log } from '../logger'
import { getGoogleOAuthConfig, type GoogleOAuthConfig } from './config'
import {
  decryptTokenSet,
  encryptTokenSet,
  isTokenEncryptionAvailable,
  refreshAccessToken,
  revokeToken,
  runOAuthFlow
} from './googleAuth'
import { deleteEvent, findOrCreateDedicatedCalendar, insertEvent, listEvents, updateEvent } from './googleApi'
import type { RemoteCalendarEvent } from './googleApi'

let syncInProgress = false

export async function getCalendarStatus(): Promise<CalendarStatus> {
  const auth = getCalendarAuth()
  const syncState = getCalendarSyncState()
  return {
    connected: !!auth,
    calendarName: auth?.calendarName ?? null,
    lastSyncedAt: syncState.lastSyncedAt,
    syncing: syncInProgress
  }
}

export async function connectCalendar(): Promise<CalendarStatus> {
  const config = getGoogleOAuthConfig()
  if (!config) {
    throw new Error('Google Calendar sync is not configured for this build (missing OAuth client credentials).')
  }
  if (!isTokenEncryptionAvailable()) {
    throw new Error('This system has no OS-level credential encryption available, so calendar sync is unavailable.')
  }

  const tokens = await runOAuthFlow(config)
  const { id: calendarId, name: calendarName } = await findOrCreateDedicatedCalendar(tokens.accessToken)

  saveCalendarAuth({ encryptedToken: encryptTokenSet(tokens), calendarId, calendarName })
  saveCalendarSyncState({ lastSyncedAt: null, syncToken: null })

  return getCalendarStatus()
}

export async function disconnectCalendar(): Promise<CalendarStatus> {
  const auth = getCalendarAuth()
  if (auth) {
    try {
      const tokens = decryptTokenSet(auth.encryptedToken)
      await revokeToken(tokens.accessToken)
    } catch (err) {
      log.warn('Failed to decrypt/revoke Google Calendar token during disconnect', err)
    }
  }
  clearCalendarAuth()
  clearCalendarSyncState()
  clearAllCalendarEventIds()
  return getCalendarStatus()
}

const REFRESH_MARGIN_MS = 5 * 60 * 1000

async function getValidAccessToken(auth: StoredCalendarAuth, config: GoogleOAuthConfig): Promise<string> {
  const tokens = decryptTokenSet(auth.encryptedToken)
  if (tokens.expiresAt - Date.now() > REFRESH_MARGIN_MS) return tokens.accessToken

  const refreshed = await refreshAccessToken(config, tokens.refreshToken)
  saveCalendarAuth({ ...auth, encryptedToken: encryptTokenSet(refreshed) })
  return refreshed.accessToken
}

interface ContentFields {
  title: string
  notes?: string
  dueDate: string
}

function contentEquals(local: ContentFields, remote: RemoteCalendarEvent): boolean {
  return local.title === remote.title && (local.notes ?? '') === remote.notes && local.dueDate === remote.dueDate
}

export type ConflictResolution = 'push' | 'pull' | 'noop'

/** Pure decision for a task that changed locally AND has a same-cycle remote delta entry (a
 *  genuine concurrent edit) - decides whose content should win. A remote deletion always wins
 *  over a concurrent local edit (simplest, safest default: never silently resurrect on Google's
 *  behalf). Otherwise, whichever side has the later timestamp wins; a local task no longer
 *  matching its remote counterpart in content but with an equal-or-later updatedAt keeps local. */
export function resolveConflict(
  local: { updatedAt: string } & ContentFields,
  remote: RemoteCalendarEvent
): ConflictResolution {
  if (remote.deleted) return 'pull'
  if (contentEquals(local, remote)) return 'noop'
  return Date.parse(remote.updated) > Date.parse(local.updatedAt) ? 'pull' : 'push'
}

/** Runs one full sync pass: drains any queued remote deletions, pulls the delta of calendar
 *  changes since the last pass (or everything, on the first pass / after an expired syncToken),
 *  pushes local changes since the last pass, and resolves any item that changed on both sides. */
export async function syncNow(): Promise<CalendarSyncResult> {
  const auth = getCalendarAuth()
  const config = getGoogleOAuthConfig()
  if (!auth || !config) {
    return { status: await getCalendarStatus(), pushed: 0, pulled: 0, error: 'Not connected' }
  }
  if (syncInProgress) {
    return { status: await getCalendarStatus(), pushed: 0, pulled: 0 }
  }

  syncInProgress = true
  try {
    const accessToken = await getValidAccessToken(auth, config)

    let pushed = 0
    let pulled = 0

    // Drain deletions queued since the last pass first, so a task deleted locally never lingers
    // on the calendar even if something below this point fails partway through.
    for (const eventId of getPendingCalendarDeletes()) {
      await deleteEvent(accessToken, auth.calendarId, eventId)
      clearPendingCalendarDeletes([eventId])
      pushed++
    }

    const syncState = getCalendarSyncState()
    const {
      events: remoteDelta,
      nextSyncToken,
      fullResync
    } = await listEvents(accessToken, auth.calendarId, syncState.syncToken)

    const localTasks = getTasks()
    const byEventId = new Map(localTasks.filter((t) => t.calendarEventId).map((t) => [t.calendarEventId as string, t]))
    const remoteById = new Map(remoteDelta.map((e) => [e.id, e]))

    // No reliable "changed since" watermark on the very first sync, or right after Google
    // invalidated our syncToken and forced a full re-list - treat every current task as a
    // push candidate in that case rather than risk missing a real local change.
    const watermark = fullResync ? null : syncState.lastSyncedAt
    const pushCandidates = localTasks.filter((t) => !watermark || t.updatedAt > watermark)

    const handledRemoteIds = new Set<string>()

    for (const task of pushCandidates) {
      if (!task.calendarEventId) {
        const created = await insertEvent(accessToken, auth.calendarId, task)
        await updateTask(task.id, { calendarEventId: created.id })
        pushed++
        continue
      }

      const remote = remoteById.get(task.calendarEventId)
      if (!remote) {
        // Linked event has no delta entry this pass - it didn't change remotely, so the local edit wins outright.
        await updateEvent(accessToken, auth.calendarId, task.calendarEventId, task)
        pushed++
        continue
      }

      handledRemoteIds.add(remote.id)
      const resolution = resolveConflict(task, remote)
      if (resolution === 'push') {
        await updateEvent(accessToken, auth.calendarId, task.calendarEventId, task)
        pushed++
      } else if (resolution === 'pull') {
        if (remote.deleted) await pullDeleteTask(task.id)
        else await updateTask(task.id, { title: remote.title, notes: remote.notes, dueDate: remote.dueDate })
        pulled++
      }
    }

    for (const remote of remoteDelta) {
      if (handledRemoteIds.has(remote.id)) continue
      const local = byEventId.get(remote.id)

      if (local) {
        if (remote.deleted) {
          await pullDeleteTask(local.id)
          pulled++
        } else if (!contentEquals(local, remote)) {
          await updateTask(local.id, { title: remote.title, notes: remote.notes, dueDate: remote.dueDate })
          pulled++
        }
        continue
      }

      if (remote.deleted) continue // nothing local ever existed for it - already consistent

      await createTaskFromCalendar(
        { title: remote.title, dueDate: remote.dueDate, notes: remote.notes || undefined },
        remote.id
      )
      pulled++
    }

    saveCalendarSyncState({ lastSyncedAt: new Date().toISOString(), syncToken: nextSyncToken })

    return {
      status: {
        connected: true,
        calendarName: auth.calendarName,
        lastSyncedAt: new Date().toISOString(),
        syncing: false
      },
      pushed,
      pulled
    }
  } catch (err) {
    log.error('Calendar sync pass failed', err)
    return {
      status: await getCalendarStatus(),
      pushed: 0,
      pulled: 0,
      error: err instanceof Error ? err.message : String(err)
    }
  } finally {
    syncInProgress = false
  }
}

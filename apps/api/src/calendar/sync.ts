import { createHash, createHmac, randomUUID } from 'node:crypto'
import type { CalendarEvent, SyncMutation, Task } from '@ekagram/contract'
import { and, asc, eq, gt, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm'
import type { Config } from '../config'
import type { Db, Tx } from '../db/client'
import { eventFromRow, taskFromRow } from '../db/mappers'
import { calendarConnections, calendarLinks, calendarSkips, events, tasks } from '../db/schema'
import { pushMutations } from '../sync/push'
import { decryptToken, encryptToken } from './crypto'
import { GoogleGrantError, googleClient, refreshAccessToken, type GoogleClient } from './googleAuth'
import {
  GoogleApiError,
  SyncTokenExpired,
  googleCalendarApi,
  type GoogleCalendarApi,
  type GoogleEvent
} from './googleCalendar'
import {
  eventFromGoogle,
  eventToGoogle,
  googleIdFor,
  instanceId,
  localIdFor,
  originalStartIn,
  taskFromGoogle,
  taskToGoogle
} from './mapping'

// Google Calendar sync (#146), run by the server for every connected account, so every app gets it.
//
// Each run, for one account: first Google's changes come in (events from the primary calendar, and
// edits to tasks in the tasks calendar), then Ekagram's go out (events, and tasks as all-day events in
// a calendar Ekagram makes for them). Google's changes are applied as sync mutations dated with
// Google's `updated`, so a conflict is settled as any other edit is: the later one wins. Links remember
// which Google event each record is, its etag and the record's version as last synced, so neither
// side's change echoes back. Local changes are found by server version from a cursor, so an edit
// made while a run is going is sent by the next (not lost, as the desktop-only sync of #42 lost them).
//
// Every write checks the connection is still the one this run started with (its generation): a
// disconnect (or a reconnect) waits for a write in progress, and stops the run after it.

/** How often an account is synced without push notifications, and with them (as a safety net). */
const SYNC_EVERY_MS = 2 * 60_000
const SYNC_EVERY_WATCHED_MS = 15 * 60_000
/** After a failure, before trying again. */
const RETRY_AFTER_MS = 5 * 60_000
/** A run that hasn't finished in this long is taken to have died (its claim lapses). */
const CLAIM_MS = 10 * 60_000
/** A first sync brings in events that ended at most this long ago (and every repeating one). */
const FIRST_SYNC_HISTORY_MS = 30 * 24 * 60 * 60_000
/** Local changes sent per batch. */
const PUSH_BATCH = 100
/** Renew push notifications this long before they expire. */
const WATCH_RENEW_MS = 24 * 60 * 60_000

export const TASKS_CALENDAR_NAME = 'Ekagram tasks'

/** The connection was removed or replaced while this run went on. */
class Disconnected extends Error {}

type Connection = typeof calendarConnections.$inferSelect
type Link = typeof calendarLinks.$inferSelect

export interface CalendarSyncOptions {
  now?: () => Date
  onError?: (err: unknown, userId: string) => void
  /** At most this many accounts per call. */
  limit?: number
}

/** A mutation id that's the same for the same Google change, so applying it twice is a no-op. */
function mutationIdFor(parts: string[]): string {
  const h = createHash('sha256').update(parts.join('|')).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}

/** The secret a push-notification channel carries, so a notification can't be forged. */
export const channelToken = (key: Buffer, userId: string, generation: string, channelId: string) =>
  createHmac('sha256', key).update(`${userId}:${generation}:${channelId}`).digest('base64url')

/**
 * Syncs every connected account that's due (and not being synced elsewhere). Returns how many ran.
 * Every API instance may call it: an account is claimed before it's synced.
 */
export async function runCalendarSync(db: Db, config: Config, options: CalendarSyncOptions = {}): Promise<number> {
  const client = googleClient(config)
  if (!client) return 0
  const clock = options.now ?? (() => new Date())
  // Taken afresh for each account: a claim is dated when it's made, not when the round began.
  const due = (now: Date) =>
    and(
      sql`${calendarConnections.status} <> 'reauth'`,
      or(isNull(calendarConnections.nextSyncAt), lte(calendarConnections.nextSyncAt, now)),
      or(
        isNull(calendarConnections.syncStartedAt),
        lt(calendarConnections.syncStartedAt, new Date(now.getTime() - CLAIM_MS))
      )
    )
  const candidates = await db
    .select({ userId: calendarConnections.userId })
    .from(calendarConnections)
    .where(due(clock()))
    .orderBy(sql`${calendarConnections.nextSyncAt} NULLS FIRST`)
    .limit(options.limit ?? 20)
  let ran = 0
  for (const { userId } of candidates) {
    const now = clock()
    const [claimed] = await db
      .update(calendarConnections)
      .set({ syncStartedAt: now })
      .where(and(eq(calendarConnections.userId, userId), due(now)))
      .returning()
    if (!claimed) continue
    ran++
    try {
      await syncConnection(db, config, client, claimed, options)
    } catch (err) {
      options.onError?.(err, userId)
    }
  }
  return ran
}

/** One run for one account (claimed by the caller). */
export async function syncConnection(
  db: Db,
  config: Config,
  client: GoogleClient,
  connection: Connection,
  options: CalendarSyncOptions = {}
): Promise<void> {
  const clock = options.now ?? (() => new Date())
  const startedAt = clock()
  const { userId, generation } = connection
  const key = config.calendarTokenKey
  const state = {
    accessToken: connection.accessToken ? decryptToken(key, userId, connection.accessToken) : null,
    accessExpiresAt: connection.accessExpiresAt,
    calendarTimeZone: connection.calendarTimeZone,
    eventsSyncToken: connection.eventsSyncToken,
    tasksCalendarId: connection.tasksCalendarId,
    tasksSyncToken: connection.tasksSyncToken,
    eventsCursor: connection.eventsCursor,
    tasksCursor: connection.tasksCursor,
    watchChannelId: connection.watchChannelId,
    watchResourceId: connection.watchResourceId,
    watchExpiresAt: connection.watchExpiresAt,
    defaultReminders: [] as number[]
  }
  const refreshToken = decryptToken(key, userId, connection.refreshToken)

  /** Saves where the run got to, and how it went - only onto the connection it started with. */
  const finish = async (outcome: { status: 'ok' | 'error' | 'reauth'; lastError: string | null }) => {
    const finishedAt = clock()
    const watched = state.watchExpiresAt !== null && state.watchExpiresAt > finishedAt
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(calendarSkips)
      .where(eq(calendarSkips.userId, userId))
    await db
      .update(calendarConnections)
      .set({
        accessToken: state.accessToken ? encryptToken(key, userId, state.accessToken) : null,
        accessExpiresAt: state.accessExpiresAt,
        calendarTimeZone: state.calendarTimeZone,
        eventsSyncToken: state.eventsSyncToken,
        tasksCalendarId: state.tasksCalendarId,
        tasksSyncToken: state.tasksSyncToken,
        eventsCursor: state.eventsCursor,
        tasksCursor: state.tasksCursor,
        watchChannelId: state.watchChannelId,
        watchResourceId: state.watchResourceId,
        watchExpiresAt: state.watchExpiresAt,
        status: outcome.status,
        lastError: outcome.lastError,
        skipped: count,
        ...(outcome.status === 'ok' ? { lastSyncedAt: startedAt } : {}),
        syncStartedAt: null,
        // Asked for again during the run (a notification from Google, "Sync now"): that stands.
        nextSyncAt: sql`CASE WHEN ${calendarConnections.nextSyncAt} > ${startedAt} THEN ${calendarConnections.nextSyncAt} ELSE ${new Date(
          finishedAt.getTime() +
            (outcome.status === 'ok' ? (watched ? SYNC_EVERY_WATCHED_MS : SYNC_EVERY_MS) : RETRY_AFTER_MS)
        )} END`,
        updatedAt: finishedAt
      })
      .where(and(eq(calendarConnections.userId, userId), eq(calendarConnections.generation, generation)))
  }

  if (!refreshToken) {
    await finish({ status: 'reauth', lastError: 'The stored permission can’t be read' })
    return
  }

  const accessToken = async () => {
    const soon = clock().getTime() + 60_000
    if (state.accessToken && state.accessExpiresAt && state.accessExpiresAt.getTime() > soon) return state.accessToken
    const tokens = await refreshAccessToken(client, refreshToken)
    state.accessToken = tokens.accessToken
    state.accessExpiresAt = tokens.expiresAt
    return tokens.accessToken
  }
  const api = googleCalendarApi(client, accessToken)

  /** Keeps the claim fresh while a long run goes on, so no other instance takes it over. */
  let heartbeat = startedAt.getTime()
  const keepClaim = async () => {
    const now = clock()
    if (now.getTime() - heartbeat < 60_000) return
    heartbeat = now.getTime()
    await db
      .update(calendarConnections)
      .set({ syncStartedAt: now })
      .where(and(eq(calendarConnections.userId, userId), eq(calendarConnections.generation, generation)))
  }

  /** A write, only while this run's connection is still the account's. */
  const guarded = async <T>(write: (tx: Tx) => Promise<T>) => {
    await keepClaim()
    return db.transaction(async (tx) => {
      const [live] = await tx
        .select({ userId: calendarConnections.userId })
        .from(calendarConnections)
        .where(and(eq(calendarConnections.userId, userId), eq(calendarConnections.generation, generation)))
        .for('share')
      if (!live) throw new Disconnected()
      return write(tx)
    })
  }

  const run = new SyncRun(db, userId, api, state, guarded, clock)
  try {
    await run.pullEvents()
    await run.ensureTasksCalendar()
    await run.pullTasks()
    await run.pushEvents()
    await run.pushTasks()
    await run.ensureWatch(config, key, generation)
    await finish({ status: 'ok', lastError: null })
  } catch (err) {
    if (err instanceof Disconnected) return
    if (err instanceof GoogleGrantError || (err instanceof GoogleApiError && err.status === 401)) {
      await finish({ status: 'reauth', lastError: 'Google no longer accepts Ekagram’s permission' })
      return
    }
    await finish({ status: 'error', lastError: describe(err) })
    options.onError?.(err, userId)
  }
}

/** A failure in words safe to show. */
function describe(err: unknown): string {
  if (err instanceof GoogleApiError) {
    return err.transient ? 'Google Calendar is busy or unreachable' : `Google Calendar refused a change (${err.status})`
  }
  return 'Google Calendar couldn’t be reached'
}

type State = {
  calendarTimeZone: string | null
  eventsSyncToken: string | null
  tasksCalendarId: string | null
  tasksSyncToken: string | null
  eventsCursor: bigint
  tasksCursor: bigint
  watchChannelId: string | null
  watchResourceId: string | null
  watchExpiresAt: Date | null
  defaultReminders: number[]
}

class SyncRun {
  constructor(
    private readonly db: Db,
    private readonly userId: string,
    private readonly api: GoogleCalendarApi,
    private readonly state: State,
    private readonly guarded: <T>(write: (tx: Tx) => Promise<T>) => Promise<T>,
    private readonly clock: () => Date
  ) {}

  private get zone() {
    return this.state.calendarTimeZone ?? 'UTC'
  }

  // ---- links

  private async links(kind: Link['kind'], by: 'localId' | 'googleId', ids: string[]): Promise<Map<string, Link>> {
    if (ids.length === 0) return new Map()
    const column = by === 'localId' ? calendarLinks.localId : calendarLinks.googleId
    const rows = await this.db
      .select()
      .from(calendarLinks)
      .where(and(eq(calendarLinks.userId, this.userId), eq(calendarLinks.kind, kind), inArray(column, ids)))
    return new Map(rows.map((r) => [by === 'localId' ? r.localId : r.googleId, r]))
  }

  private saveLink(tx: Tx, link: Omit<Link, 'userId'>) {
    const row = { userId: this.userId, ...link }
    return tx
      .insert(calendarLinks)
      .values(row)
      .onConflictDoUpdate({
        target: [calendarLinks.userId, calendarLinks.kind, calendarLinks.localId],
        set: { googleId: row.googleId, etag: row.etag, syncedVersion: row.syncedVersion }
      })
  }

  private dropLink(tx: Tx, kind: Link['kind'], localId: string) {
    return tx
      .delete(calendarLinks)
      .where(
        and(eq(calendarLinks.userId, this.userId), eq(calendarLinks.kind, kind), eq(calendarLinks.localId, localId))
      )
  }

  private skip(tx: Tx, googleId: string, reason: string | null) {
    if (reason === null) {
      return tx
        .delete(calendarSkips)
        .where(and(eq(calendarSkips.userId, this.userId), eq(calendarSkips.googleId, googleId)))
    }
    return tx
      .insert(calendarSkips)
      .values({ userId: this.userId, googleId, reason })
      .onConflictDoUpdate({ target: [calendarSkips.userId, calendarSkips.googleId], set: { reason } })
  }

  /** Applies one change as a sync mutation (last write wins); returns the new version if it applied. */
  private async apply(tx: Tx, mutation: SyncMutation): Promise<bigint | null> {
    const [result] = await pushMutations(tx, this.userId, [mutation])
    return result.status === 'applied' && result.version !== null ? BigInt(result.version) : null
  }

  private async event(localId: string): Promise<CalendarEvent | null> {
    const [row] = await this.db
      .select()
      .from(events)
      .where(and(eq(events.userId, this.userId), eq(events.id, localId), isNull(events.deletedAt)))
    return row ? eventFromRow(row) : null
  }

  // ---- Google → Ekagram

  async pullEvents(): Promise<void> {
    let full = !this.state.eventsSyncToken
    let pageToken: string | undefined
    /** Occurrences whose series hadn't come yet (it may be on a later page): tried again at the end. */
    let waiting: GoogleEvent[] = []
    for (;;) {
      let page
      try {
        page = await this.api.listEvents('primary', { syncToken: this.state.eventsSyncToken, pageToken })
      } catch (err) {
        if (!(err instanceof SyncTokenExpired) || full) throw err
        // Everything again; changes already applied are recognized by their etag and do nothing.
        this.state.eventsSyncToken = null
        full = true
        pageToken = undefined
        waiting = []
        continue
      }
      if (page.timeZone) this.state.calendarTimeZone = page.timeZone
      if (page.defaultReminders) {
        this.state.defaultReminders = page.defaultReminders.map((r) => r.minutes ?? 0).filter((m) => m > 0)
      }
      // Whole events first, so a changed occurrence finds its series.
      const items = [...page.items].sort((a, b) => Number(!!a.recurringEventId) - Number(!!b.recurringEventId))
      const links = await this.pageLinks(items)
      for (const item of items) {
        if ((await this.pullEvent(item, full, links, false)) === 'waiting') waiting.push(item)
      }
      pageToken = page.nextPageToken
      if (!pageToken) {
        if (waiting.length) {
          const later = await this.pageLinks(waiting)
          for (const item of waiting) await this.pullEvent(item, full, later, true)
        }
        this.state.eventsSyncToken = page.nextSyncToken ?? null
        return
      }
    }
  }

  /** The links for a page's events and their series, in one query. */
  private pageLinks(items: GoogleEvent[]) {
    const ids = items.flatMap((i) => (i.recurringEventId ? [i.id, i.recurringEventId] : [i.id]))
    return this.links('event', 'googleId', [...new Set(ids)])
  }

  /** A link by Google id: from the page's, or looked up (a series from an earlier page). */
  private async linkOf(links: Map<string, Link>, googleId: string): Promise<Link | undefined> {
    if (links.has(googleId)) return links.get(googleId)
    const found = (await this.links('event', 'googleId', [googleId])).get(googleId)
    if (found) links.set(googleId, found)
    return found
  }

  private async pullEvent(
    item: GoogleEvent,
    full: boolean,
    links: Map<string, Link>,
    lastTry: boolean
  ): Promise<'done' | 'waiting'> {
    const link = links.get(item.id)
    // Already as Google has it (our own write coming back, or nothing new).
    if (link && item.etag && link.etag === item.etag) return 'done'
    const now = this.clock().toISOString()
    const forget = async (tx: Tx, local: Link) => {
      await this.apply(tx, {
        mutationId: mutationIdFor(['gcal-delete', this.userId, item.id, item.etag ?? item.updated ?? '']),
        op: 'delete',
        entity: 'event',
        id: local.localId,
        updatedAt: item.updated ?? now
      })
      await this.dropLink(tx, 'event', local.localId)
      links.delete(item.id)
    }

    if (item.status === 'cancelled') {
      if (item.recurringEventId) return this.pullCancelledOccurrence(item, link, links, lastTry)
      await this.guarded(async (tx) => {
        if (link) await forget(tx, link)
        await this.skip(tx, item.id, null)
      })
      return 'done'
    }

    const localId = link?.localId ?? (await this.ownEvent(item)) ?? localIdFor(item.id)
    const existing = await this.event(localId)
    // A first sync leaves out what's long over (it stays in Google; a later change brings it in).
    if (full && !link && !existing && !item.recurrence && !item.recurringEventId) {
      const end = item.end?.dateTime ?? (item.end?.date ? `${item.end.date}T00:00:00Z` : undefined)
      if (end && Date.parse(end) < this.clock().getTime() - FIRST_SYNC_HISTORY_MS) return 'done'
    }
    let series: CalendarEvent | null = null
    if (item.recurringEventId) {
      const seriesLink = await this.linkOf(links, item.recurringEventId)
      series = seriesLink ? await this.event(seriesLink.localId) : null
      if (!series && !lastTry) return 'waiting'
    }
    const mapped = eventFromGoogle(localId, item, {
      calendarZone: this.zone,
      defaultReminders: this.state.defaultReminders,
      existing,
      series,
      now
    })
    await this.guarded(async (tx) => {
      if (!mapped.ok) {
        await this.skip(tx, item.id, mapped.reason)
        // Changed in Google into something Ekagram can't hold: Ekagram's copy goes (Google's stays, and
        // is counted as left out), so an edit here can't overwrite what was done there.
        if (link) await forget(tx, link)
        return
      }
      await this.skip(tx, item.id, null)
      const version = await this.apply(tx, {
        mutationId: mutationIdFor(['gcal', this.userId, item.id, item.etag ?? item.updated ?? '']),
        op: 'upsert',
        entity: 'event',
        data: mapped.event
      })
      // Not applied: Ekagram's copy is newer, and keeps its version, so it's sent to Google next.
      const saved = {
        kind: 'event' as const,
        localId,
        googleId: item.id,
        etag: item.etag ?? null,
        syncedVersion: version ?? link?.syncedVersion ?? null
      }
      await this.saveLink(tx, saved)
      links.set(item.id, { userId: this.userId, ...saved })
    })
    return 'done'
  }

  /** The Ekagram event a Google event is, when Ekagram put it there (and its link was forgotten, as on
   *  disconnecting): connecting again then finds it instead of bringing it in as another event. */
  private async ownEvent(item: GoogleEvent): Promise<string | null> {
    const claimed = item.extendedProperties?.private?.ekagramId
    if (typeof claimed !== 'string' || !claimed || claimed.length > 200) return null
    // Only a record no other Google event is linked to.
    if ((await this.links('event', 'localId', [claimed])).has(claimed)) return null
    const [row] = await this.db
      .select({ id: events.id })
      .from(events)
      .where(and(eq(events.userId, this.userId), eq(events.id, claimed)))
    return row ? claimed : null
  }

  /** One occurrence of a repeating event removed in Google: removed from the series in Ekagram. */
  private async pullCancelledOccurrence(
    item: GoogleEvent,
    link: Link | undefined,
    links: Map<string, Link>,
    lastTry: boolean
  ): Promise<'done' | 'waiting'> {
    const seriesLink = await this.linkOf(links, item.recurringEventId!)
    const series = seriesLink ? await this.event(seriesLink.localId) : null
    if (!series && !lastTry) return 'waiting'
    const now = this.clock().toISOString()
    await this.guarded(async (tx) => {
      if (link) {
        await this.apply(tx, {
          mutationId: mutationIdFor(['gcal-delete', this.userId, item.id, item.etag ?? '']),
          op: 'delete',
          entity: 'event',
          id: link.localId,
          updatedAt: item.updated ?? now
        })
        await this.dropLink(tx, 'event', link.localId)
        links.delete(item.id)
      }
      if (!series || !seriesLink) return
      const originalStart = originalStartIn(series, item.originalStartTime)
      if (!originalStart || series.exdates.includes(originalStart)) return
      const version = await this.apply(tx, {
        mutationId: mutationIdFor(['gcal-exdate', this.userId, item.id, item.etag ?? '']),
        op: 'upsert',
        entity: 'event',
        // Adds to the series as Ekagram has it now, so it's dated after it (a removed occurrence doesn't
        // compete with the series' own, perhaps later, changes).
        data: {
          ...series,
          exdates: [...series.exdates, originalStart],
          updatedAt: new Date(Math.max(Date.parse(item.updated ?? now), Date.parse(series.updatedAt) + 1)).toISOString()
        }
      })
      // Google already has it this way: no need to send the series back.
      if (version !== null) {
        await this.saveLink(tx, { ...seriesLink, syncedVersion: version })
        links.set(seriesLink.googleId, { ...seriesLink, syncedVersion: version })
      }
    })
    return 'done'
  }

  // ---- tasks

  async ensureTasksCalendar(): Promise<void> {
    if (this.state.tasksCalendarId) return
    const created = await this.api.createCalendar(TASKS_CALENDAR_NAME, this.zone)
    // Kept at once (not at the end of the run), so a run that doesn't finish can't leave it unknown
    // and the next make another; made for a connection that's gone, it's removed again.
    try {
      await this.guarded((tx) =>
        tx
          .update(calendarConnections)
          .set({ tasksCalendarId: created.id, tasksSyncToken: null, tasksCursor: 0n })
          .where(eq(calendarConnections.userId, this.userId))
      )
    } catch (err) {
      await this.api.deleteCalendar(created.id).catch(() => {})
      throw err
    }
    this.state.tasksCalendarId = created.id
    this.state.tasksSyncToken = null
    this.state.tasksCursor = 0n
  }

  /** Edits made in Google to tasks' events: a new title, or another day. Removing one there only
   *  unlinks it (the task stays, in Ekagram). Events added there by hand aren't tasks. */
  async pullTasks(): Promise<void> {
    const calendarId = this.state.tasksCalendarId!
    let pageToken: string | undefined
    let full = !this.state.tasksSyncToken
    for (;;) {
      let page
      try {
        page = await this.api.listEvents(calendarId, { syncToken: this.state.tasksSyncToken, pageToken })
      } catch (err) {
        if (err instanceof GoogleApiError && err.status === 404) {
          // The tasks calendar was deleted in Google: make it again, and send every task to it.
          this.state.tasksCalendarId = null
          this.state.tasksCursor = 0n
          await this.guarded((tx) =>
            tx.delete(calendarLinks).where(and(eq(calendarLinks.userId, this.userId), eq(calendarLinks.kind, 'task')))
          )
          await this.ensureTasksCalendar()
          return
        }
        if (!(err instanceof SyncTokenExpired) || full) throw err
        this.state.tasksSyncToken = null
        full = true
        pageToken = undefined
        continue
      }
      const links = await this.links(
        'task',
        'googleId',
        page.items.map((i) => i.id)
      )
      for (const item of page.items) {
        const link = links.get(item.id)
        if (!link || (item.etag && link.etag === item.etag)) continue
        if (item.status === 'cancelled') {
          await this.guarded((tx) => this.dropLink(tx, 'task', link.localId))
          continue
        }
        const [row] = await this.db
          .select()
          .from(tasks)
          .where(and(eq(tasks.userId, this.userId), eq(tasks.id, link.localId), isNull(tasks.deletedAt)))
        if (!row) continue
        const task = taskFromRow(row)
        const changed = taskFromGoogle(item, task, this.zone)
        await this.guarded(async (tx) => {
          let version: bigint | null = null
          if (changed.title !== task.title || changed.dueDate !== task.dueDate) {
            version = await this.apply(tx, {
              mutationId: mutationIdFor(['gcal-task', this.userId, item.id, item.etag ?? '']),
              op: 'upsert',
              entity: 'task',
              data: { ...changed, updatedAt: item.updated ?? this.clock().toISOString() }
            })
          }
          await this.saveLink(tx, { ...link, etag: item.etag ?? null, syncedVersion: version ?? link.syncedVersion })
        })
      }
      pageToken = page.nextPageToken
      if (!pageToken) {
        this.state.tasksSyncToken = page.nextSyncToken ?? null
        return
      }
    }
  }

  // ---- Ekagram → Google

  /** Inserts with Ekagram's own id; if Google already has it (sent before), replaces it instead. */
  private async upsertGoogle(calendarId: string, googleId: string, body: object): Promise<GoogleEvent> {
    try {
      return await this.api.insertEvent(calendarId, { ...body, id: googleId })
    } catch (err) {
      if (!(err instanceof GoogleApiError && err.status === 409)) throw err
      return this.api.updateEvent(calendarId, googleId, { ...body, status: 'confirmed' })
    }
  }

  /** Replaces a linked event; if Google no longer has it, sends it again as new. */
  private async replaceGoogle(calendarId: string, googleId: string, body: object): Promise<GoogleEvent> {
    try {
      return await this.api.updateEvent(calendarId, googleId, body)
    } catch (err) {
      if (!(err instanceof GoogleApiError && (err.status === 404 || err.status === 410))) throw err
      return this.api.insertEvent(calendarId, body)
    }
  }

  /** One change Google refused on its own (not the connection, not for now): left out, the rest go on. */
  private refusedAlone(err: unknown) {
    return err instanceof GoogleApiError && !err.transient && [400, 403, 404, 409, 410, 412].includes(err.status)
  }

  async pushEvents(): Promise<void> {
    /** Changed occurrences whose series wasn't in Google yet (it's in a later batch): sent at the end. */
    const waiting: string[] = []
    for (;;) {
      const rows = await this.db
        .select()
        .from(events)
        .where(and(eq(events.userId, this.userId), gt(events.serverVersion, this.state.eventsCursor)))
        .orderBy(asc(events.serverVersion))
        .limit(PUSH_BATCH)
      if (rows.length === 0) break
      const links = await this.links(
        'event',
        'localId',
        rows.map((r) => r.id)
      )
      // Whole events before changed occurrences, which need their series in Google first.
      const ordered = [...rows].sort(
        (a, b) => Number(a.recurringEventId !== null) - Number(b.recurringEventId !== null)
      )
      for (const row of ordered) {
        const link = links.get(row.id)
        if (link?.syncedVersion === row.serverVersion) continue
        try {
          const saved = await this.pushEvent(row, link)
          if (saved === 'waiting') waiting.push(row.id)
          else if (saved) links.set(row.id, saved)
        } catch (err) {
          // Refused on its own: left out (the cursor moves past it) until it changes again.
          if (!this.refusedAlone(err)) throw err
        }
      }
      this.state.eventsCursor = rows[rows.length - 1].serverVersion
    }
    if (waiting.length === 0) return
    const rows = await this.db
      .select()
      .from(events)
      .where(and(eq(events.userId, this.userId), inArray(events.id, waiting)))
    const links = await this.links('event', 'localId', waiting)
    for (const row of rows) {
      try {
        await this.pushEvent(row, links.get(row.id))
      } catch (err) {
        if (!this.refusedAlone(err)) throw err
      }
    }
  }

  private async pushEvent(row: typeof events.$inferSelect, link: Link | undefined): Promise<Link | null | 'waiting'> {
    if (row.deletedAt) {
      if (!link) return null
      // A changed occurrence's removal is its series' business (an EXDATE, sent with the series).
      if (!row.recurringEventId) await this.api.deleteEvent('primary', link.googleId)
      await this.guarded((tx) => this.dropLink(tx, 'event', row.id))
      return null
    }
    const event = eventFromRow(row)
    let saved: GoogleEvent
    if (event.recurringEventId && event.originalStart) {
      const seriesLink = (await this.links('event', 'localId', [event.recurringEventId])).get(event.recurringEventId)
      const series = seriesLink ? await this.event(event.recurringEventId) : null
      if (!seriesLink || !series) return 'waiting'
      const body = eventToGoogle(event, { googleId: seriesLink.googleId, event: series })
      saved = await this.api.updateEvent(
        'primary',
        link?.googleId ?? instanceId(seriesLink.googleId, series, event.originalStart),
        body
      )
    } else {
      const body = eventToGoogle(event)
      saved = link
        ? await this.replaceGoogle('primary', link.googleId, body)
        : await this.upsertGoogle('primary', googleIdFor('event', event.id), body)
    }
    const next = {
      kind: 'event' as const,
      localId: row.id,
      googleId: saved.id,
      etag: saved.etag ?? null,
      syncedVersion: row.serverVersion
    }
    await this.guarded((tx) => this.saveLink(tx, next))
    return { userId: this.userId, ...next }
  }

  /** Tasks with a due date that aren't done appear in the tasks calendar; done or deleted, they leave. */
  async pushTasks(): Promise<void> {
    const calendarId = this.state.tasksCalendarId!
    for (;;) {
      const rows = await this.db
        .select()
        .from(tasks)
        .where(and(eq(tasks.userId, this.userId), gt(tasks.serverVersion, this.state.tasksCursor)))
        .orderBy(asc(tasks.serverVersion))
        .limit(PUSH_BATCH)
      if (rows.length === 0) return
      const links = await this.links(
        'task',
        'localId',
        rows.map((r) => r.id)
      )
      for (const row of rows) {
        const link = links.get(row.id)
        if (link?.syncedVersion === row.serverVersion) continue
        try {
          if (row.deletedAt || row.completed) {
            if (!link) continue
            await this.api.deleteEvent(calendarId, link.googleId)
            await this.guarded((tx) => this.dropLink(tx, 'task', row.id))
            continue
          }
          const body = taskToGoogle(taskFromRow(row) as Task)
          const saved = link
            ? await this.replaceGoogle(calendarId, link.googleId, body)
            : await this.upsertGoogle(calendarId, googleIdFor('task', row.id), body)
          await this.guarded((tx) =>
            this.saveLink(tx, {
              kind: 'task',
              localId: row.id,
              googleId: saved.id,
              etag: saved.etag ?? null,
              syncedVersion: row.serverVersion
            })
          )
        } catch (err) {
          if (!this.refusedAlone(err)) throw err
        }
      }
      this.state.tasksCursor = rows[rows.length - 1].serverVersion
    }
  }

  // ---- push notifications

  /** Asks Google to say when the primary calendar changes - only reachable at a public https URL. */
  async ensureWatch(config: Config, key: Buffer, generation: string): Promise<void> {
    if (!config.publicUrl.startsWith('https://')) return
    const now = this.clock().getTime()
    if (this.state.watchExpiresAt && this.state.watchExpiresAt.getTime() > now + WATCH_RENEW_MS) return
    if (this.state.watchChannelId && this.state.watchResourceId) {
      await this.api.stopChannel(this.state.watchChannelId, this.state.watchResourceId).catch(() => {})
    }
    const id = randomUUID()
    try {
      const channel = await this.api.watch('primary', {
        id,
        token: channelToken(key, this.userId, generation, id),
        address: `${config.publicUrl}/calendar/google/webhook`
      })
      this.state.watchChannelId = id
      this.state.watchResourceId = channel.resourceId
      this.state.watchExpiresAt = new Date(channel.expiration ? Number(channel.expiration) : now + 7 * 86_400_000)
    } catch {
      // Without notifications, syncing every couple of minutes still catches everything.
      this.state.watchChannelId = null
      this.state.watchResourceId = null
      this.state.watchExpiresAt = null
    }
  }
}

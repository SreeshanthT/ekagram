import { randomUUID } from 'node:crypto'
import type { CalendarEvent, SyncMutation, Task } from '@ekagram/contract'
import { and, eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { App } from '../app'
import type { Config } from '../config'
import { eventFromRow, taskFromRow } from '../db/mappers'
import { calendarConnections, calendarLinks, events, tasks } from '../db/schema'
import { pushMutations } from '../sync/push'
import { createTestApp, testConfig } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { startFakeGoogle, type FakeEvent, type FakeGoogle } from '../test/fakeGoogle'
import { createEvent, createSignedInUser, createTask } from '../test/factories'
import { googleClient } from './googleAuth'
import { googleIdFor } from './mapping'
import { runCalendarSync, syncConnection, TASKS_CALENDAR_NAME } from './sync'

let t: TestDatabase
let google: FakeGoogle
let app: App
let config: Config

const WEB = 'http://localhost:5180'
const DAY = 86_400_000

beforeAll(async () => {
  t = await createTestDatabase()
  google = await startFakeGoogle()
  ;({ app, config } = await createTestApp(t, {
    env: {
      GOOGLE_CLIENT_ID: 'client-id',
      GOOGLE_CLIENT_SECRET: 'client-secret',
      GOOGLE_ENDPOINTS_URL: google.url,
      TRUSTED_ORIGINS: WEB
    }
  }))
})

afterAll(async () => {
  await app?.close()
  await google?.close()
  await t?.destroy()
})

beforeEach(() => {
  google.failNext = null
  google.refuse = null
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type User = Awaited<ReturnType<typeof createSignedInUser>> & { email: string }

/** A signed-in account connected to its own Google account (through the real connect flow). */
async function connectedUser(): Promise<User> {
  const user = await createSignedInUser(t.db)
  const email = `${randomUUID().slice(0, 8)}@gmail.test`
  await connect({ ...user, email })
  return { ...user, email }
}

async function connect(user: User) {
  google.nextConsent = { email: user.email }
  const start = await app.inject({
    method: 'POST',
    url: '/calendar/google/connect',
    headers: user.headers,
    payload: { returnTo: `${WEB}/settings` }
  })
  const fromGoogle = await fetch(start.json().url, { redirect: 'manual' })
  const callback = new URL(fromGoogle.headers.get('location')!)
  const back = new URL(
    (await app.inject({ method: 'GET', url: `${callback.pathname}${callback.search}` })).headers.location as string
  )
  const done = await app.inject({
    method: 'POST',
    url: '/calendar/google/finish',
    headers: user.headers,
    payload: { state: back.searchParams.get('calendar_state'), code: back.searchParams.get('calendar_code') }
  })
  expect(done.json().outcome).toBe('connected')
}

const connection = async (user: User) =>
  (await t.db.select().from(calendarConnections).where(eq(calendarConnections.userId, user.id)))[0]

/** One sync run for the account, now. */
async function sync(user: User, cfg = config) {
  await syncConnection(t.db, cfg, googleClient(cfg)!, await connection(user))
}

const localEvents = async (user: User) =>
  (
    await t.db
      .select()
      .from(events)
      .where(and(eq(events.userId, user.id), isNull(events.deletedAt)))
  ).map(eventFromRow)
const localEvent = async (user: User, id: string) =>
  (
    await t.db
      .select()
      .from(events)
      .where(and(eq(events.userId, user.id), eq(events.id, id)))
  )[0]
const localTask = async (user: User, id: string) =>
  taskFromRow(
    (
      await t.db
        .select()
        .from(tasks)
        .where(and(eq(tasks.userId, user.id), eq(tasks.id, id)))
    )[0]
  )

const live = (list: FakeEvent[]) => list.filter((e) => e.status !== 'cancelled')
const tasksCalendar = (user: User) => google.calendars(user.email).find((c) => c.summary === TASKS_CALENDAR_NAME)!.id

/** A change made on a device, as it reaches the server. */
async function edit(user: User, entity: 'event' | 'task', record: CalendarEvent | Task, at = new Date()) {
  const [result] = await pushMutations(t.db, user.id, [
    { mutationId: randomUUID(), op: 'upsert', entity, data: { ...record, updatedAt: at.toISOString() } } as SyncMutation
  ])
  expect(result.status).toBe('applied')
}
async function remove(user: User, entity: 'event' | 'task', id: string, at = new Date()) {
  await pushMutations(t.db, user.id, [
    { mutationId: randomUUID(), op: 'delete', entity, id, updatedAt: at.toISOString() }
  ])
}

const timed = (summary: string, start: string, end: string, extra: Partial<FakeEvent> = {}): Partial<FakeEvent> => ({
  summary,
  start: { dateTime: start, timeZone: 'Europe/London' },
  end: { dateTime: end, timeZone: 'Europe/London' },
  ...extra
})

describe('the first sync', () => {
  it('brings Google’s events in and sends Ekagram’s out, with tasks in a calendar of their own', async () => {
    const user = await connectedUser()
    const standup = google.add(
      user.email,
      timed('Standup', '2026-10-05T09:00:00+01:00', '2026-10-05T09:15:00+01:00', { recurrence: ['RRULE:FREQ=DAILY'] })
    )
    google.add(user.email, timed('Dentist', '2026-10-07T15:00:00+01:00', '2026-10-07T16:00:00+01:00'))
    google.add(user.email, timed('Long ago', '2026-07-01T09:00:00+01:00', '2026-07-01T10:00:00+01:00'))
    google.add(
      user.email,
      timed('Every hour', '2026-10-05T09:00:00+01:00', '2026-10-05T09:05:00+01:00', {
        recurrence: ['RRULE:FREQ=HOURLY']
      })
    )
    const review = await createEvent(t.db, user.id, { title: 'Review' })
    const task = await createTask(t.db, user.id, { title: 'File taxes', dueDate: '2026-10-09' })
    await createTask(t.db, user.id, { title: 'Done already', completed: true, completedAt: new Date().toISOString() })

    await sync(user)

    const mine = await localEvents(user)
    expect(mine.map((e) => e.title).sort()).toEqual(['Dentist', 'Review', 'Standup'])
    expect(mine.find((e) => e.title === 'Standup')).toMatchObject({
      rrule: 'FREQ=DAILY',
      start: '2026-10-05T09:00',
      timeZone: 'Europe/London'
    })
    expect(live(google.events(user.email)).find((e) => e.id === googleIdFor('event', review.id))).toMatchObject({
      summary: 'Review',
      start: { dateTime: '2026-10-05T09:00:00', timeZone: 'Europe/London' }
    })
    expect(live(google.events(user.email, tasksCalendar(user))).map((e) => [e.summary, e.start?.date])).toEqual([
      ['File taxes', task.dueDate]
    ])
    const after = await connection(user)
    expect(after).toMatchObject({ status: 'ok', lastError: null, skipped: 1 })
    expect(after.lastSyncedAt).not.toBeNull()
    expect(standup.id).toBeTruthy()
  })

  it('then has nothing to do: neither side’s changes come back as new ones', async () => {
    const user = await connectedUser()
    google.add(user.email, timed('Gym', '2026-10-06T07:00:00+01:00', '2026-10-06T08:00:00+01:00'))
    await createEvent(t.db, user.id, { title: 'Review' })
    await createTask(t.db, user.id, { title: 'Plan', dueDate: '2026-10-10' })
    await sync(user)
    const versions = (await localEvents(user)).map((e) => e.updatedAt)
    const writes = () => google.calls.filter((c) => !c.startsWith('GET')).length

    const before = writes()
    await sync(user)
    expect(writes()).toBe(before)
    expect((await localEvents(user)).map((e) => e.updatedAt)).toEqual(versions)
    expect(live(google.events(user.email)).length).toBe(2)
  })
})

describe('changes', () => {
  it('made in Google come in, and made in Ekagram go out', async () => {
    const user = await connectedUser()
    const gym = google.add(user.email, timed('Gym', '2026-10-06T07:00:00+01:00', '2026-10-06T08:00:00+01:00'))
    const review = await createEvent(t.db, user.id, { title: 'Review' })
    await sync(user)

    google.edit(user.email, gym.id, {
      summary: 'Gym (legs)',
      start: { dateTime: '2026-10-06T18:00:00+01:00', timeZone: 'Europe/London' },
      end: { dateTime: '2026-10-06T19:00:00+01:00', timeZone: 'Europe/London' }
    })
    await edit(user, 'event', {
      ...review,
      title: 'Review (moved)',
      start: '2026-10-05T11:00',
      end: '2026-10-05T12:00'
    })
    await sync(user)

    expect((await localEvents(user)).find((e) => e.title.startsWith('Gym'))).toMatchObject({
      title: 'Gym (legs)',
      start: '2026-10-06T18:00'
    })
    expect(google.events(user.email).find((e) => e.id === googleIdFor('event', review.id))).toMatchObject({
      summary: 'Review (moved)',
      start: { dateTime: '2026-10-05T11:00:00' }
    })
  })

  it('made on both sides: the later one wins, on both sides', async () => {
    const user = await connectedUser()
    const review = await createEvent(t.db, user.id, { title: 'Review' })
    await sync(user)
    const gid = googleIdFor('event', review.id)

    // Ekagram first, Google later: Google's stays.
    await edit(user, 'event', { ...review, title: 'Ekagram’s title' })
    await sleep(20)
    google.edit(user.email, gid, { summary: 'Google’s title' })
    await sync(user)
    expect((await localEvents(user))[0].title).toBe('Google’s title')
    expect(google.events(user.email).find((e) => e.id === gid)!.summary).toBe('Google’s title')

    // Google first, Ekagram later: Ekagram's goes out.
    google.edit(user.email, gid, { summary: 'Google again' })
    const current = (await localEvents(user))[0]
    await edit(user, 'event', { ...current, title: 'Ekagram wins' }, new Date(Date.now() + 1000))
    await sync(user)
    expect((await localEvents(user))[0].title).toBe('Ekagram wins')
    expect(google.events(user.email).find((e) => e.id === gid)!.summary).toBe('Ekagram wins')
  })

  it('deletes: in Google, and in Ekagram', async () => {
    const user = await connectedUser()
    const gym = google.add(user.email, timed('Gym', '2026-10-06T07:00:00+01:00', '2026-10-06T08:00:00+01:00'))
    const review = await createEvent(t.db, user.id, { title: 'Review' })
    await sync(user)
    const gymLocal = (await localEvents(user)).find((e) => e.title === 'Gym')!

    google.remove(user.email, gym.id)
    await remove(user, 'event', review.id)
    await sync(user)

    expect((await localEvent(user, gymLocal.id)).deletedAt).not.toBeNull()
    expect(google.events(user.email).find((e) => e.id === googleIdFor('event', review.id))!.status).toBe('cancelled')
    expect(await t.db.select().from(calendarLinks).where(eq(calendarLinks.userId, user.id))).toEqual([])
  })

  it('undoing a delete brings the event back in Google too (not deleted again on the next sync)', async () => {
    const user = await connectedUser()
    const review = await createEvent(t.db, user.id, { title: 'Review' })
    await sync(user)
    await remove(user, 'event', review.id, new Date(Date.now() - 2000))
    await sync(user)
    // Undo: the record comes back, newer than its delete.
    await edit(user, 'event', review, new Date())
    await sync(user)
    await sync(user)
    const copies = google.events(user.email).filter((e) => e.summary === 'Review')
    expect(copies.map((e) => e.status)).toEqual(['confirmed'])
    expect((await localEvent(user, review.id)).deletedAt).toBeNull()
  })
})

describe('repeating events', () => {
  it('an occurrence removed or changed in Google is removed or changed in Ekagram', async () => {
    const user = await connectedUser()
    const series = google.add(
      user.email,
      timed('Standup', '2026-10-05T09:00:00+01:00', '2026-10-05T09:15:00+01:00', { recurrence: ['RRULE:FREQ=DAILY'] })
    )
    await sync(user)
    const local = (await localEvents(user))[0]

    google.remove(user.email, `${series.id}_20261006T080000Z`)
    google.edit(
      user.email,
      `${series.id}_20261007T080000Z`,
      timed('Standup (late)', '2026-10-07T10:00:00+01:00', '2026-10-07T10:15:00+01:00')
    )
    await sync(user)

    const mine = await localEvents(user)
    expect(mine.find((e) => e.id === local.id)!.exdates).toEqual(['2026-10-06T09:00'])
    expect(mine.find((e) => e.recurringEventId === local.id)).toMatchObject({
      title: 'Standup (late)',
      originalStart: '2026-10-07T09:00',
      start: '2026-10-07T10:00'
    })
  })

  it('an occurrence changed or removed in Ekagram is an exception, or an EXDATE, in Google', async () => {
    const user = await connectedUser()
    const series = await createEvent(t.db, user.id, {
      title: 'Standup',
      start: '2026-10-05T09:00',
      end: '2026-10-05T09:15',
      rrule: 'FREQ=DAILY'
    })
    await sync(user)
    await createEvent(t.db, user.id, {
      title: 'Standup (moved)',
      start: '2026-10-07T11:00',
      end: '2026-10-07T11:15',
      recurringEventId: series.id,
      originalStart: '2026-10-07T09:00'
    })
    await edit(user, 'event', { ...series, exdates: ['2026-10-06T09:00'] })
    await sync(user)

    const gid = googleIdFor('event', series.id)
    const held = google.events(user.email)
    expect(held.find((e) => e.id === gid)!.recurrence).toEqual([
      'RRULE:FREQ=DAILY',
      'EXDATE;TZID=Europe/London:20261006T090000'
    ])
    expect(held.find((e) => e.id === `${gid}_20261007T080000Z`)).toMatchObject({
      summary: 'Standup (moved)',
      recurringEventId: gid,
      start: { dateTime: '2026-10-07T11:00:00' }
    })
  })
})

describe('tasks', () => {
  it('leave Google when done, and take a new day or title from Google', async () => {
    const user = await connectedUser()
    const plan = await createTask(t.db, user.id, { title: 'Plan', dueDate: '2026-10-10' })
    const taxes = await createTask(t.db, user.id, { title: 'File taxes', dueDate: '2026-10-09' })
    await sync(user)
    const calendar = tasksCalendar(user)

    await edit(user, 'task', { ...plan, completed: true, completedAt: new Date().toISOString() })
    google.edit(
      user.email,
      googleIdFor('task', taxes.id),
      { summary: 'File taxes (both)', start: { date: '2026-10-12' }, end: { date: '2026-10-13' } },
      calendar
    )
    await sync(user)

    expect(live(google.events(user.email, calendar)).map((e) => e.summary)).toEqual(['File taxes (both)'])
    expect(await localTask(user, taxes.id)).toMatchObject({ title: 'File taxes (both)', dueDate: '2026-10-12' })
    // Removing a task's event in Google leaves the task alone.
    google.remove(user.email, googleIdFor('task', taxes.id), calendar)
    await sync(user)
    expect((await localTask(user, taxes.id)).title).toBe('File taxes (both)')
  })

  it('come back if the tasks calendar was deleted in Google', async () => {
    const user = await connectedUser()
    await createTask(t.db, user.id, { title: 'Plan', dueDate: '2026-10-10' })
    await sync(user)
    const first = tasksCalendar(user)
    await fetch(`${google.url}/calendar/v3/calendars/${encodeURIComponent(first)}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${await accessTokenOf(user)}` }
    })
    await sync(user)
    await sync(user)
    expect(live(google.events(user.email, tasksCalendar(user))).map((e) => e.summary)).toEqual(['Plan'])
  })
})

/** The account's current access token, as the server holds it. */
async function accessTokenOf(user: User) {
  const { decryptToken } = await import('./crypto')
  return decryptToken(config.calendarTokenKey, user.id, (await connection(user)).accessToken!)
}

describe('when things go wrong', () => {
  it('a sync token Google stopped accepting means listing again, without duplicates', async () => {
    const user = await connectedUser()
    google.add(user.email, timed('Gym', '2026-10-06T07:00:00+01:00', '2026-10-06T08:00:00+01:00'))
    await sync(user)
    google.expireSyncTokens()
    google.add(user.email, timed('Swim', '2026-10-08T07:00:00+01:00', '2026-10-08T08:00:00+01:00'))
    await sync(user)
    expect((await localEvents(user)).map((e) => e.title).sort()).toEqual(['Gym', 'Swim'])
  })

  it('Google busy: the run stops, says so, and the next one carries on where it was', async () => {
    const user = await connectedUser()
    await sync(user)
    const review = await createEvent(t.db, user.id, { title: 'Review' })
    google.failNext = 503
    await sync(user)
    expect(await connection(user)).toMatchObject({
      status: 'error',
      lastError: 'Google Calendar is busy or unreachable'
    })
    await sync(user)
    expect(await connection(user)).toMatchObject({ status: 'ok', lastError: null })
    expect(live(google.events(user.email)).map((e) => e.id)).toContain(googleIdFor('event', review.id))
  })

  it('an event Google refuses on its own doesn’t hold up the others, or the next syncs', async () => {
    const user = await connectedUser()
    await sync(user)
    const first = await createEvent(t.db, user.id, { title: 'Refused' })
    const second = await createEvent(t.db, user.id, { title: 'Fine' })
    google.refuse = (call, body) => (call.startsWith('POST') && body.summary === 'Refused' ? 400 : null)
    await sync(user)
    google.refuse = null
    expect(live(google.events(user.email)).map((e) => e.summary)).toEqual(['Fine'])
    expect((await connection(user)).status).toBe('ok')
    await edit(user, 'event', { ...first, title: 'Refused, then fixed' })
    await sync(user)
    expect(
      live(google.events(user.email))
        .map((e) => e.summary)
        .sort()
    ).toEqual(['Fine', 'Refused, then fixed'])
    void second
  })

  it('Google no longer accepting the permission asks to connect again', async () => {
    const user = await connectedUser()
    await sync(user)
    for (const token of google.liveRefreshTokens()) {
      await fetch(`${google.url}/revoke`, { method: 'POST', body: new URLSearchParams({ token }) })
    }
    await t.db
      .update(calendarConnections)
      .set({ accessExpiresAt: new Date(0) })
      .where(eq(calendarConnections.userId, user.id))
    await sync(user)
    expect((await connection(user)).status).toBe('reauth')
    const status = await app.inject({ method: 'GET', url: '/calendar/google', headers: user.headers })
    expect(status.json()).toMatchObject({ connected: true, status: 'reauth' })
  })
})

describe('disconnecting and connecting again', () => {
  it('a run for a connection that’s gone writes nothing', async () => {
    const user = await connectedUser()
    google.add(user.email, timed('Gym', '2026-10-06T07:00:00+01:00', '2026-10-06T08:00:00+01:00'))
    const stale = await connection(user)
    await app.inject({ method: 'DELETE', url: '/calendar/google', headers: user.headers })
    await syncConnection(t.db, config, googleClient(config)!, stale)
    expect(await localEvents(user)).toEqual([])
    expect(await t.db.select().from(calendarLinks).where(eq(calendarLinks.userId, user.id))).toEqual([])
  })

  it('removes the tasks calendar, and connecting again duplicates nothing', async () => {
    const user = await connectedUser()
    google.add(user.email, timed('Gym', '2026-10-06T07:00:00+01:00', '2026-10-06T08:00:00+01:00'))
    await createEvent(t.db, user.id, { title: 'Review' })
    await createTask(t.db, user.id, { title: 'Plan', dueDate: '2026-10-10' })
    await sync(user)

    await app.inject({ method: 'DELETE', url: '/calendar/google', headers: user.headers })
    await expect.poll(() => google.calendars(user.email).some((c) => c.summary === TASKS_CALENDAR_NAME)).toBe(false)

    await connect(user)
    await sync(user)
    await sync(user)
    expect(
      live(google.events(user.email))
        .map((e) => e.summary)
        .sort()
    ).toEqual(['Gym', 'Review'])
    expect((await localEvents(user)).map((e) => e.title).sort()).toEqual(['Gym', 'Review'])
    expect(live(google.events(user.email, tasksCalendar(user))).map((e) => e.summary)).toEqual(['Plan'])
  })
})

describe('scheduling', () => {
  it('syncs each due account once at a time, and not again until it’s due', async () => {
    const user = await connectedUser()
    google.add(user.email, timed('Gym', '2026-10-06T07:00:00+01:00', '2026-10-06T08:00:00+01:00'))
    const [a, b] = await Promise.all([runCalendarSync(t.db, config), runCalendarSync(t.db, config)])
    expect(a + b).toBeGreaterThanOrEqual(1)
    expect((await localEvents(user)).map((e) => e.title)).toEqual(['Gym'])
    const next = (await connection(user)).nextSyncAt!
    expect(next.getTime()).toBeGreaterThan(Date.now() + 60_000)
    // "Sync now" makes it due.
    await app.inject({ method: 'POST', url: '/calendar/google/sync', headers: user.headers })
    expect((await connection(user)).nextSyncAt!.getTime()).toBeLessThanOrEqual(Date.now())
  })

  it('asks Google for notifications at a public https address, and trusts only real ones', async () => {
    const user = await connectedUser()
    const https = testConfig(t.url, {
      GOOGLE_CLIENT_ID: 'client-id',
      GOOGLE_CLIENT_SECRET: 'client-secret',
      GOOGLE_ENDPOINTS_URL: google.url,
      PUBLIC_URL: 'https://api.ekagram.test'
    })
    await sync(user, https)
    const { watchChannelId } = await connection(user)
    const channel = google.channels.get(watchChannelId!)!
    expect(channel.address).toBe('https://api.ekagram.test/calendar/google/webhook')

    const notify = (token: string) =>
      app.inject({
        method: 'POST',
        url: '/calendar/google/webhook',
        headers: {
          'x-goog-channel-id': watchChannelId!,
          'x-goog-channel-token': token,
          'x-goog-resource-state': 'exists'
        }
      })
    await t.db
      .update(calendarConnections)
      .set({ nextSyncAt: new Date(Date.now() + DAY) })
      .where(eq(calendarConnections.userId, user.id))
    expect((await notify('forged')).statusCode).toBe(204)
    expect((await connection(user)).nextSyncAt!.getTime()).toBeGreaterThan(Date.now())
    await notify(channel.token)
    expect((await connection(user)).nextSyncAt!.getTime()).toBeLessThanOrEqual(Date.now())
  })
})

describe('review fixes', () => {
  it('brings in a changed occurrence whose series comes on a later page', async () => {
    const user = await connectedUser()
    const series = google.add(
      user.email,
      timed('Standup', '2026-10-05T09:00:00+01:00', '2026-10-05T09:15:00+01:00', { recurrence: ['RRULE:FREQ=DAILY'] })
    )
    google.edit(
      user.email,
      `${series.id}_20261007T080000Z`,
      timed('Standup (late)', '2026-10-07T10:00:00+01:00', '2026-10-07T10:15:00+01:00')
    )
    google.remove(user.email, `${series.id}_20261006T080000Z`)
    for (let i = 0; i < 250; i++)
      google.add(user.email, timed(`Filler ${i}`, '2026-10-20T09:00:00+01:00', '2026-10-20T10:00:00+01:00'))
    // The series changes last: it's listed on the second page, after its occurrences.
    google.edit(user.email, series.id, { summary: 'Standup!' })
    await sync(user)
    const mine = await localEvents(user)
    const local = mine.find((e) => e.title === 'Standup!')!
    expect(local.exdates).toEqual(['2026-10-06T09:00'])
    expect(mine.find((e) => e.recurringEventId === local.id)?.title).toBe('Standup (late)')
    expect((await connection(user)).skipped).toBe(0)
  }, 60_000)

  it('keeps a "sync soon" asked for while a run was going', async () => {
    const user = await connectedUser()
    await t.db
      .update(calendarConnections)
      .set({ nextSyncAt: new Date() })
      .where(eq(calendarConnections.userId, user.id))
    // The run began a minute ago, before the request.
    const began = new Date(Date.now() - 60_000)
    await syncConnection(t.db, config, googleClient(config)!, await connection(user), { now: () => began })
    expect((await connection(user)).nextSyncAt!.getTime()).toBeLessThanOrEqual(Date.now())
  })

  it('an event changed in Google into one Ekagram can’t hold leaves Ekagram, and stays as it is in Google', async () => {
    const user = await connectedUser()
    const gym = google.add(
      user.email,
      timed('Gym', '2026-10-06T07:00:00+01:00', '2026-10-06T08:00:00+01:00', { recurrence: ['RRULE:FREQ=WEEKLY'] })
    )
    await sync(user)
    google.edit(user.email, gym.id, { recurrence: ['RRULE:FREQ=WEEKLY', 'RDATE;VALUE=DATE:20261009'] })
    await sync(user)
    expect(await localEvents(user)).toEqual([])
    expect(google.events(user.email).find((e) => e.id === gym.id)!.recurrence).toContain('RDATE;VALUE=DATE:20261009')
    expect((await connection(user)).skipped).toBe(1)
  })

  it('reconnecting resets push notifications, and another Google account’s tasks calendar is removed', async () => {
    const user = await connectedUser()
    const https = testConfig(t.url, {
      GOOGLE_CLIENT_ID: 'client-id',
      GOOGLE_CLIENT_SECRET: 'client-secret',
      GOOGLE_ENDPOINTS_URL: google.url,
      PUBLIC_URL: 'https://api.ekagram.test'
    })
    await createTask(t.db, user.id, { title: 'Plan', dueDate: '2026-10-10' })
    await sync(user, https)
    const channel = (await connection(user)).watchChannelId!
    await connect(user)
    expect(await connection(user)).toMatchObject({ watchChannelId: null, watchExpiresAt: null })
    await expect.poll(() => google.channels.has(channel)).toBe(false)

    const first = user.email
    await connect({ ...user, email: `${randomUUID().slice(0, 8)}@gmail.test` })
    await expect.poll(() => google.calendars(first).some((c) => c.summary === TASKS_CALENDAR_NAME)).toBe(false)
  })
})

describe('more cases', () => {
  it('does nothing without Google configured', async () => {
    expect(await runCalendarSync(t.db, testConfig(t.url))).toBe(0)
  })

  it('a stored permission that can’t be read asks to connect again', async () => {
    const user = await connectedUser()
    await t.db
      .update(calendarConnections)
      .set({ refreshToken: 'v1.garbage' })
      .where(eq(calendarConnections.userId, user.id))
    await sync(user)
    expect((await connection(user)).status).toBe('reauth')
  })

  it('says when Google refused something, apart from being busy', async () => {
    const user = await connectedUser()
    google.failNext = 400
    await sync(user)
    expect((await connection(user)).lastError).toBe('Google Calendar refused a change (400)')
  })

  it('keeps push notifications while they last, and renews them before they run out', async () => {
    const user = await connectedUser()
    const https = testConfig(t.url, {
      GOOGLE_CLIENT_ID: 'client-id',
      GOOGLE_CLIENT_SECRET: 'client-secret',
      GOOGLE_ENDPOINTS_URL: google.url,
      PUBLIC_URL: 'https://api.ekagram.test'
    })
    await sync(user, https)
    const first = (await connection(user)).watchChannelId!
    await sync(user, https)
    expect((await connection(user)).watchChannelId).toBe(first)
    await t.db
      .update(calendarConnections)
      .set({ watchExpiresAt: new Date(Date.now() + 3600_000) })
      .where(eq(calendarConnections.userId, user.id))
    await sync(user, https)
    const renewed = (await connection(user)).watchChannelId!
    expect(renewed).not.toBe(first)
    expect(google.channels.has(first)).toBe(false)
    expect(google.channels.has(renewed)).toBe(true)
    // Google refusing notifications: syncing goes on without them.
    await t.db
      .update(calendarConnections)
      .set({ watchExpiresAt: new Date() })
      .where(eq(calendarConnections.userId, user.id))
    google.refuse = (call) => (call.endsWith('/events/watch') ? 403 : null)
    await sync(user, https)
    expect(await connection(user)).toMatchObject({ status: 'ok', watchChannelId: null })
  })

  it('task edits each way: a renamed task goes out, a note added in Google changes nothing', async () => {
    const user = await connectedUser()
    const plan = await createTask(t.db, user.id, { title: 'Plan', dueDate: '2026-10-10' })
    await sync(user)
    const calendar = tasksCalendar(user)
    await edit(user, 'task', { ...plan, title: 'Plan the week' })
    await sync(user)
    expect(live(google.events(user.email, calendar)).map((e) => e.summary)).toEqual(['Plan the week'])
    const before = await localTask(user, plan.id)
    google.edit(user.email, googleIdFor('task', plan.id), { description: 'a note' }, calendar)
    await sync(user)
    expect((await localTask(user, plan.id)).updatedAt).toBe(before.updatedAt)
  })
})

describe('Google losing track', () => {
  it('an event Google can no longer find is sent again as new', async () => {
    const user = await connectedUser()
    const review = await createEvent(t.db, user.id, { title: 'Review' })
    await sync(user)
    await edit(user, 'event', { ...review, title: 'Review (again)' })
    let once = true
    google.refuse = (call) => {
      if (once && call.startsWith('PUT')) {
        once = false
        return 404
      }
      return null
    }
    await sync(user)
    expect(
      live(google.events(user.email))
        .map((e) => e.summary)
        .sort()
    ).toEqual(['Review', 'Review (again)'])
  })

  it('a task Google refuses is left out, and the others still go', async () => {
    const user = await connectedUser()
    await createTask(t.db, user.id, { title: 'Refused task', dueDate: '2026-10-10' })
    await createTask(t.db, user.id, { title: 'Fine task', dueDate: '2026-10-11' })
    google.refuse = (call, body) => (call.startsWith('POST') && body.summary === 'Refused task' ? 400 : null)
    await sync(user)
    expect(live(google.events(user.email, tasksCalendar(user))).map((e) => e.summary)).toEqual(['Fine task'])
    expect((await connection(user)).status).toBe('ok')
  })
})

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  DEFAULT_SETTINGS,
  type ApiError,
  type CompleteRecurringResult,
  type FocusSession,
  type CalendarEvent,
  type Note,
  type Project,
  type SavedFilter,
  type Settings,
  type Task
} from '@ekagram/contract'
import type { LightMyRequestResponse } from 'fastify'
import { eq } from 'drizzle-orm'
import type { App } from '../app'
import { events } from '../db/schema'
import { createTestApp } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { createSignedInUser } from '../test/factories'

let t: TestDatabase
let app: App
/** Authorization headers for two independent users. */
let alice: Record<string, string>
let bob: Record<string, string>

beforeAll(async () => {
  t = await createTestDatabase()
  ;({ app } = await createTestApp(t))
  alice = (await createSignedInUser(t.db)).headers
  bob = (await createSignedInUser(t.db)).headers
})

afterAll(async () => {
  await app?.close()
  await t?.destroy()
})

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE'
const call = (who: Record<string, string>, method: Method, url: string, payload?: unknown) =>
  app.inject({ method, url, headers: who, ...(payload !== undefined ? { payload: payload as object } : {}) })

const newTask = (overrides: Record<string, unknown> = {}) => ({
  title: 'Write report',
  dueDate: '2026-01-14',
  ...overrides
})

async function createTask(who: Record<string, string>, overrides: Record<string, unknown> = {}): Promise<Task> {
  const res = await call(who, 'POST', '/tasks', newTask(overrides))
  expect(res.statusCode).toBe(201)
  return res.json<Task>()
}

const errorCode = (res: LightMyRequestResponse) => res.json<ApiError>().error.code

describe('authentication', () => {
  it('requires a signed-in user on every resource', async () => {
    for (const [method, url] of [
      ['GET', '/tasks'],
      ['POST', '/tasks'],
      ['GET', '/projects'],
      ['GET', '/filters'],
      ['GET', '/notes'],
      ['GET', '/events'],
      ['POST', '/events'],
      ['POST', '/notes'],
      ['GET', '/sessions'],
      ['GET', '/settings'],
      ['PATCH', '/settings']
    ] as const) {
      const res = await app.inject({ method, url, payload: method === 'GET' ? undefined : {} })
      expect(res.statusCode, `${method} ${url}`).toBe(401)
    }
  })
})

describe('tasks', () => {
  it('creates with server-set timestamps and defaults, then reads it back', async () => {
    const before = Date.now()
    const task = await createTask(alice, { tags: ['work'], estimatedPomodoros: 3 })
    expect(task).toMatchObject({
      title: 'Write report',
      dueDate: '2026-01-14',
      completed: false,
      completedAt: null,
      estimatedPomodoros: 3,
      completedPomodoros: 0,
      tags: ['work'],
      recurrence: null
    })
    expect(Date.parse(task.createdAt)).toBeGreaterThanOrEqual(before - 1000)
    expect(task.updatedAt).toBe(task.createdAt)

    const got = await call(alice, 'GET', `/tasks/${task.id}`)
    expect(got.json<Task>()).toEqual(task)
  })

  it('treats a repeated create with the same client id as a no-op', async () => {
    const id = crypto.randomUUID()
    const first = await call(alice, 'POST', '/tasks', newTask({ id, title: 'Once' }))
    const again = await call(alice, 'POST', '/tasks', newTask({ id, title: 'Different title' }))
    expect(first.statusCode).toBe(201)
    expect(again.statusCode).toBe(200)
    expect(again.json<Task>()).toEqual(first.json<Task>())
  })

  it('rejects impossible dates and non-ISO timestamps with 400, not 500', async () => {
    for (const body of [newTask({ dueDate: '2026-02-30' }), newTask({ dueDate: '2027-02-29' })]) {
      const res = await call(alice, 'POST', '/tasks', body)
      expect(res.statusCode).toBe(400)
      expect(errorCode(res)).toBe('validation_failed')
    }
    const task = await createTask(alice)
    expect((await call(alice, 'PATCH', `/tasks/${task.id}`, { completedAt: 'yesterday' })).statusCode).toBe(400)
    expect((await call(alice, 'PATCH', `/tasks/${task.id}`, { dueDate: '2026-04-31' })).statusCode).toBe(400)
  })

  it('validates input with the contract schemas', async () => {
    const res = await call(alice, 'POST', '/tasks', { title: '', dueDate: 'tomorrow' })
    expect(res.statusCode).toBe(400)
    expect(errorCode(res)).toBe('validation_failed')
    const bad = await call(alice, 'PATCH', `/tasks/${(await createTask(alice)).id}`, { estimatedPomodoros: 0 })
    expect(bad.statusCode).toBe(400)
  })

  it('patches only the given fields and bumps updatedAt, ignoring fields clients may not set', async () => {
    const task = await createTask(alice)
    await new Promise((r) => setTimeout(r, 5))
    const res = await call(alice, 'PATCH', `/tasks/${task.id}`, {
      title: 'Renamed',
      order: 7.5,
      completedAt: '2026-01-15T10:00:00.000Z',
      completed: true,
      updatedAt: '1999-01-01T00:00:00.000Z',
      createdAt: '1999-01-01T00:00:00.000Z'
    })
    expect(res.statusCode).toBe(200)
    const updated = res.json<Task>()
    expect(updated).toMatchObject({
      title: 'Renamed',
      order: 7.5,
      completed: true,
      completedAt: '2026-01-15T10:00:00.000Z'
    })
    expect(updated.createdAt).toBe(task.createdAt)
    expect(Date.parse(updated.updatedAt)).toBeGreaterThan(Date.parse(task.updatedAt))
  })

  it('lists live tasks a page at a time', async () => {
    const fresh = (await createSignedInUser(t.db)).headers
    const created: Task[] = []
    for (let i = 0; i < 5; i++) created.push(await createTask(fresh, { title: `T${i}` }))
    await call(fresh, 'DELETE', `/tasks/${created[4].id}`)

    const page1 = await call(fresh, 'GET', '/tasks?limit=2')
    const body1 = page1.json<{ items: Task[]; nextCursor: string | null }>()
    expect(body1.items).toHaveLength(2)
    expect(body1.nextCursor).not.toBeNull()
    const page2 = (await call(fresh, 'GET', `/tasks?limit=2&after=${body1.nextCursor}`)).json<{
      items: Task[]
      nextCursor: string | null
    }>()
    const page3 = (await call(fresh, 'GET', `/tasks?limit=2&after=${page2.nextCursor}`)).json<{
      items: Task[]
      nextCursor: string | null
    }>()
    const all = [...body1.items, ...page2.items, ...page3.items].map((x) => x.id)
    expect(all.sort()).toEqual(
      created
        .slice(0, 4)
        .map((x) => x.id)
        .sort()
    )
    expect(page3.nextCursor).toBeNull()
  })

  it('soft-deletes and restores like the desktop app', async () => {
    const task = await createTask(alice)
    expect((await call(alice, 'DELETE', `/tasks/${task.id}`)).statusCode).toBe(204)
    expect((await call(alice, 'GET', `/tasks/${task.id}`)).statusCode).toBe(404)
    expect((await call(alice, 'DELETE', `/tasks/${task.id}`)).statusCode).toBe(404)

    const restored = await call(alice, 'POST', `/tasks/${task.id}/restore`)
    expect(restored.statusCode).toBe(200)
    expect(restored.json<Task>()).toMatchObject({ id: task.id, title: task.title })
    expect((await call(alice, 'GET', `/tasks/${task.id}`)).statusCode).toBe(200)
    // Restoring a live task is a no-op; re-creating with a deleted task's id is a conflict.
    expect((await call(alice, 'POST', `/tasks/${task.id}/restore`)).statusCode).toBe(200)
    await call(alice, 'DELETE', `/tasks/${task.id}`)
    const reuse = await call(alice, 'POST', '/tasks', newTask({ id: task.id }))
    expect(reuse.statusCode).toBe(409)
  })

  it('completes a recurring task and creates the next occurrence in one step', async () => {
    const task = await createTask(alice, { recurrence: { type: 'weekly' } })
    const res = await call(alice, 'POST', `/tasks/${task.id}/complete-recurring`, {
      completedAt: '2026-01-14T18:00:00.000Z',
      nextOccurrence: newTask({ dueDate: '2026-01-21', recurrence: { type: 'weekly' } })
    })
    expect(res.statusCode).toBe(200)
    const { completedTask, nextTask } = res.json<CompleteRecurringResult>()
    expect(completedTask).toMatchObject({ id: task.id, completed: true, completedAt: '2026-01-14T18:00:00.000Z' })
    expect(nextTask).toMatchObject({ dueDate: '2026-01-21', completed: false, recurrence: { type: 'weekly' } })
    expect(nextTask.id).not.toBe(task.id)
  })

  it('completes a task once: a second device gets 409, while a retry of the same completion gets the same result', async () => {
    const task = await createTask(alice, { recurrence: { type: 'daily' } })
    const body = {
      completedAt: '2026-01-14T18:00:00.000Z',
      nextOccurrence: newTask({ id: crypto.randomUUID(), dueDate: '2026-01-15', recurrence: { type: 'daily' } })
    }
    const first = await call(alice, 'POST', `/tasks/${task.id}/complete-recurring`, body)
    const retry = await call(alice, 'POST', `/tasks/${task.id}/complete-recurring`, body)
    expect(first.statusCode).toBe(200)
    expect(retry.statusCode).toBe(200)
    expect(retry.json<CompleteRecurringResult>().nextTask.id).toBe(first.json<CompleteRecurringResult>().nextTask.id)

    const otherDevice = await call(alice, 'POST', `/tasks/${task.id}/complete-recurring`, {
      ...body,
      nextOccurrence: newTask({ id: crypto.randomUUID(), dueDate: '2026-01-15' })
    })
    expect(otherDevice.statusCode).toBe(409)
    const nexts = (await call(alice, 'GET', '/tasks?limit=500'))
      .json<{ items: Task[] }>()
      .items.filter((x) => x.dueDate === '2026-01-15' && x.recurrence?.type === 'daily')
    expect(nexts).toHaveLength(1)
  })

  it('refuses to complete a task that is not recurring', async () => {
    const task = await createTask(alice)
    const res = await call(alice, 'POST', `/tasks/${task.id}/complete-recurring`, {
      completedAt: '2026-01-14T18:00:00.000Z',
      nextOccurrence: newTask()
    })
    expect(res.statusCode).toBe(409)
    expect((await call(alice, 'GET', `/tasks/${task.id}`)).json<Task>().completed).toBe(false)
  })

  it('rolls back the whole completion when the next occurrence is invalid for the database', async () => {
    const task = await createTask(alice, { recurrence: { type: 'daily' } })
    const deleted = await createTask(alice)
    await call(alice, 'DELETE', `/tasks/${deleted.id}`)
    // Reusing a deleted task's id for the next occurrence conflicts, which must undo the completion.
    const res = await call(alice, 'POST', `/tasks/${task.id}/complete-recurring`, {
      completedAt: '2026-01-14T18:00:00.000Z',
      nextOccurrence: newTask({ id: deleted.id })
    })
    expect(res.statusCode).toBe(409)
    expect((await call(alice, 'GET', `/tasks/${task.id}`)).json<Task>().completed).toBe(false)
  })
})

describe("one user can't reach another's records", () => {
  it('hides, and refuses to change, another user’s task - answering 404, not 403', async () => {
    const task = await createTask(alice)
    const attempts = [
      await call(bob, 'GET', `/tasks/${task.id}`),
      await call(bob, 'PATCH', `/tasks/${task.id}`, { title: 'Hijacked' }),
      await call(bob, 'DELETE', `/tasks/${task.id}`),
      await call(bob, 'POST', `/tasks/${task.id}/restore`),
      await call(bob, 'POST', `/tasks/${task.id}/complete-recurring`, {
        completedAt: '2026-01-14T18:00:00.000Z',
        nextOccurrence: newTask()
      })
    ]
    for (const res of attempts) expect(res.statusCode).toBe(404)

    const bobsList = (await call(bob, 'GET', '/tasks?limit=500')).json<{ items: Task[] }>()
    expect(bobsList.items.map((x) => x.id)).not.toContain(task.id)
    expect((await call(alice, 'GET', `/tasks/${task.id}`)).json<Task>()).toEqual(task)
  })

  it("lets a user reuse another user's id without touching the other user's record", async () => {
    const task = await createTask(alice, { title: "Alice's" })
    const bobs = await call(bob, 'POST', '/tasks', newTask({ id: task.id, title: "Bob's" }))
    expect(bobs.statusCode).toBe(201)
    expect((await call(alice, 'GET', `/tasks/${task.id}`)).json<Task>().title).toBe("Alice's")
    expect((await call(bob, 'GET', `/tasks/${task.id}`)).json<Task>().title).toBe("Bob's")
  })

  it('scopes projects, filters, sessions and settings too', async () => {
    const project = (await call(alice, 'POST', '/projects', { name: 'Private', color: '#123456' })).json<Project>()
    const filter = (await call(alice, 'POST', '/filters', { name: 'Private', tags: ['x'] })).json<SavedFilter>()
    await call(alice, 'POST', '/sessions', {
      taskId: null,
      startedAt: '2026-01-14T09:00:00.000Z',
      durationSeconds: 1500
    })
    await call(alice, 'PATCH', '/settings', { workDurationMin: 45 })

    expect((await call(bob, 'DELETE', `/projects/${project.id}`)).statusCode).toBe(404)
    expect((await call(bob, 'DELETE', `/filters/${filter.id}`)).statusCode).toBe(404)
    expect((await call(bob, 'GET', '/projects')).json<{ items: Project[] }>().items.map((p) => p.id)).not.toContain(
      project.id
    )
    expect((await call(bob, 'GET', '/filters')).json<{ items: SavedFilter[] }>().items.map((f) => f.id)).not.toContain(
      filter.id
    )
    expect((await call(bob, 'GET', '/sessions')).json<{ items: FocusSession[] }>().items).toEqual([])
    expect((await call(bob, 'GET', '/settings')).json<Settings>().workDurationMin).toBe(
      DEFAULT_SETTINGS.workDurationMin
    )
  })
})

describe('projects and filters', () => {
  it('deleting a project unlinks its tasks, like the desktop app', async () => {
    const project = (await call(alice, 'POST', '/projects', { name: 'Work', color: '#1e90ff' })).json<Project>()
    const task = await createTask(alice, { projectId: project.id })
    expect((await call(alice, 'DELETE', `/projects/${project.id}`)).statusCode).toBe(204)
    expect((await call(alice, 'GET', `/tasks/${task.id}`)).json<Task>().projectId).toBeNull()
    expect((await call(alice, 'GET', '/projects')).json<{ items: Project[] }>().items.map((p) => p.id)).not.toContain(
      project.id
    )
  })

  it('validates project colors and filter tags', async () => {
    expect((await call(alice, 'POST', '/projects', { name: 'X', color: 'red' })).statusCode).toBe(400)
    expect((await call(alice, 'POST', '/filters', { name: 'X', tags: [] })).statusCode).toBe(400)
  })

  it('creates and deletes saved filters', async () => {
    const created = await call(alice, 'POST', '/filters', { name: 'Urgent work', tags: ['urgent', 'work'] })
    expect(created.statusCode).toBe(201)
    const filter = created.json<SavedFilter>()
    expect((await call(alice, 'DELETE', `/filters/${filter.id}`)).statusCode).toBe(204)
    expect(
      (await call(alice, 'GET', '/filters')).json<{ items: SavedFilter[] }>().items.map((f) => f.id)
    ).not.toContain(filter.id)
  })
})

describe('notes', () => {
  it('creates notes and sticky notes with defaults, idempotently', async () => {
    const res = await call(alice, 'POST', '/notes', { id: 'note-1', kind: 'note', title: ' Ideas ', body: '# Plan' })
    expect(res.statusCode).toBe(201)
    const note = res.json<Note>()
    expect(note).toMatchObject({
      id: 'note-1',
      kind: 'note',
      title: 'Ideas',
      body: '# Plan',
      color: null,
      pinned: false,
      taskId: null,
      eventId: null
    })
    const again = await call(alice, 'POST', '/notes', { id: 'note-1', kind: 'note', title: 'Other', body: '' })
    expect(again.statusCode).toBe(200)
    expect(again.json<Note>().title).toBe('Ideas')

    const sticky = await call(alice, 'POST', '/notes', {
      kind: 'sticky',
      title: '',
      body: 'Call Sam',
      color: '#ffd54f'
    })
    expect(sticky.json<Note>()).toMatchObject({ kind: 'sticky', color: '#ffd54f' })
    expect((await call(alice, 'POST', '/notes', { kind: 'board', title: '', body: '' })).statusCode).toBe(400)
    expect((await call(alice, 'POST', '/notes', { kind: 'note', title: '', body: '', color: 'red' })).statusCode).toBe(
      400
    )
  })

  it('patches, lists and deletes, and keeps notes private', async () => {
    const task = await createTask(alice)
    const res = await call(alice, 'PATCH', '/notes/note-1', { pinned: true, taskId: task.id, order: 5 })
    expect(res.json<Note>()).toMatchObject({ pinned: true, taskId: task.id, order: 5 })
    expect((await call(bob, 'GET', '/notes/note-1')).statusCode).toBe(404)
    expect((await call(bob, 'GET', '/notes')).json<{ items: Note[] }>().items).toEqual([])

    expect((await call(alice, 'DELETE', '/notes/note-1')).statusCode).toBe(204)
    expect((await call(alice, 'GET', '/notes/note-1')).statusCode).toBe(404)
    const ids = (await call(alice, 'GET', '/notes')).json<{ items: Note[] }>().items.map((n) => n.id)
    expect(ids).not.toContain('note-1')
    expect(ids).toHaveLength(1)
  })
})

describe('events', () => {
  const standup = {
    title: 'Standup',
    allDay: false,
    start: '2026-10-05T09:00',
    end: '2026-10-05T09:15',
    timeZone: 'Europe/London'
  }

  it('creates an event with defaults, in its own time zone, idempotently', async () => {
    const res = await call(alice, 'POST', '/events', { id: 'ev-1', ...standup, rrule: 'FREQ=WEEKLY;BYDAY=MO' })
    expect(res.statusCode, res.body).toBe(201)
    expect(res.json<CalendarEvent>()).toMatchObject({
      ...standup,
      notes: '',
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
      exdates: [],
      recurringEventId: null,
      originalStart: null,
      reminders: [],
      color: null,
      projectId: null
    })
    expect((await call(alice, 'POST', '/events', { id: 'ev-1', ...standup, title: 'Other' })).statusCode).toBe(200)
  })

  it('refuses events that break the rules between fields', async () => {
    const bad = [
      { ...standup, end: '2026-10-05T08:00' },
      { ...standup, timeZone: 'Mars/Olympus' },
      { ...standup, start: '2026-10-05' },
      { ...standup, rrule: 'FREQ=HOURLY' },
      { ...standup, recurringEventId: 'ev-1' }
    ]
    for (const body of bad) {
      const res = await call(alice, 'POST', '/events', body)
      expect(res.statusCode, JSON.stringify(body)).toBe(400)
    }
    // An edit is checked as the whole event it makes.
    const res = await call(alice, 'PATCH', '/events/ev-1', { end: '2026-10-05T08:00' })
    expect(res.statusCode).toBe(400)
    expect(errorCode(res)).toBe('validation_failed')
  })

  it('writes nothing for an edit that changes nothing, and stamps a real edit after the stored one', async () => {
    const created = (await call(alice, 'POST', '/events', { ...standup, title: 'Stamps' })).json<CalendarEvent>()
    const same = await call(alice, 'PATCH', `/events/${created.id}`, { title: 'Stamps' })
    expect(same.json<CalendarEvent>().updatedAt).toBe(created.updatedAt)
    // A copy stamped in the future (a device whose clock runs ahead): a real edit still comes after it.
    const ahead = new Date(Date.now() + 60_000)
    await t.db.update(events).set({ updatedAt: ahead }).where(eq(events.id, created.id))
    const edited = await call(alice, 'PATCH', `/events/${created.id}`, { title: 'Later' })
    expect(Date.parse(edited.json<CalendarEvent>().updatedAt)).toBeGreaterThan(ahead.getTime())
  })

  it('removes an occurrence from its series when its override is deleted, and unlinks deleted projects', async () => {
    const project = (await call(alice, 'POST', '/projects', { name: 'Work', color: '#4f46e5' })).json<Project>()
    const series = (
      await call(alice, 'POST', '/events', { ...standup, rrule: 'FREQ=DAILY', projectId: project.id })
    ).json<CalendarEvent>()
    const override = (
      await call(alice, 'POST', '/events', {
        ...standup,
        start: '2026-10-06T11:00',
        end: '2026-10-06T11:15',
        recurringEventId: series.id,
        originalStart: '2026-10-06T09:00'
      })
    ).json<CalendarEvent>()
    expect((await call(alice, 'DELETE', `/events/${override.id}`)).statusCode).toBe(204)
    expect((await call(alice, 'GET', `/events/${series.id}`)).json<CalendarEvent>().exdates).toEqual([
      '2026-10-06T09:00'
    ])
    expect((await call(alice, 'DELETE', `/projects/${project.id}`)).statusCode).toBe(204)
    expect((await call(alice, 'GET', `/events/${series.id}`)).json<CalendarEvent>().projectId).toBeNull()
  })

  it('patches, keeps events private, and deletes a series with its overrides', async () => {
    const patched = await call(alice, 'PATCH', '/events/ev-1', { exdates: ['2026-10-12T09:00'], reminders: [10] })
    expect(patched.json<CalendarEvent>()).toMatchObject({ exdates: ['2026-10-12T09:00'], reminders: [10] })
    const override = await call(alice, 'POST', '/events', {
      ...standup,
      start: '2026-10-19T10:00',
      end: '2026-10-19T10:15',
      recurringEventId: 'ev-1',
      originalStart: '2026-10-19T09:00'
    })
    expect(override.statusCode, override.body).toBe(201)
    expect((await call(bob, 'GET', '/events/ev-1')).statusCode).toBe(404)

    expect((await call(alice, 'DELETE', '/events/ev-1')).statusCode).toBe(204)
    const left = (await call(alice, 'GET', '/events')).json<{ items: CalendarEvent[] }>().items
    expect(left.map((e) => e.id)).not.toContain(override.json<CalendarEvent>().id)
    expect(left.map((e) => e.id)).not.toContain('ev-1')
  })
})

describe('focus sessions', () => {
  it('records a session, counts a pomodoro on its task once, and filters by start time', async () => {
    const task = await createTask(alice)
    const id = crypto.randomUUID()
    const body = { id, taskId: task.id, startedAt: '2026-02-01T09:00:00.000Z', durationSeconds: 1500 }
    expect((await call(alice, 'POST', '/sessions', body)).statusCode).toBe(201)
    expect((await call(alice, 'POST', '/sessions', body)).statusCode).toBe(200)
    expect((await call(alice, 'GET', `/tasks/${task.id}`)).json<Task>().completedPomodoros).toBe(1)

    const inRange = (
      await call(alice, 'GET', '/sessions?from=2026-02-01T00:00:00.000Z&to=2026-02-02T00:00:00.000Z')
    ).json<{ items: FocusSession[] }>()
    expect(inRange.items.map((s) => s.id)).toEqual([id])
    const outOfRange = (await call(alice, 'GET', '/sessions?from=2026-03-01T00:00:00.000Z')).json<{
      items: FocusSession[]
    }>()
    expect(outOfRange.items.map((s) => s.id)).not.toContain(id)
  })

  it('keeps the calendar event a session was time-blocked for (#145)', async () => {
    const created = await call(alice, 'POST', '/sessions', {
      taskId: null,
      eventId: 'event-1',
      startedAt: '2026-02-03T09:00:00.000Z',
      durationSeconds: 600
    })
    expect(created.statusCode).toBe(201)
    expect(created.json<FocusSession>().eventId).toBe('event-1')
    const plain = await call(alice, 'POST', '/sessions', {
      taskId: null,
      startedAt: '2026-02-03T10:00:00.000Z',
      durationSeconds: 600
    })
    expect(plain.json<FocusSession>().eventId).toBeNull()
  })

  it("doesn't count pomodoros on another user's task", async () => {
    const task = await createTask(alice)
    await call(bob, 'POST', '/sessions', {
      taskId: task.id,
      startedAt: '2026-02-01T09:00:00.000Z',
      durationSeconds: 1500
    })
    expect((await call(alice, 'GET', `/tasks/${task.id}`)).json<Task>().completedPomodoros).toBe(0)
  })

  it('rejects impossible sessions', async () => {
    const res = await call(alice, 'POST', '/sessions', { taskId: null, startedAt: 'yesterday', durationSeconds: -5 })
    expect(res.statusCode).toBe(400)
  })
})

describe('settings', () => {
  it('returns defaults, saves only the keys sent, and rejects invalid values', async () => {
    const { id: carolId, headers: carol } = await createSignedInUser(t.db)
    expect((await call(carol, 'GET', '/settings')).json<Settings>()).toEqual(DEFAULT_SETTINGS)

    const saved = await call(carol, 'PATCH', '/settings', { workDurationMin: 50, dialBackground: 'ocean' })
    expect(saved.statusCode).toBe(200)
    expect(saved.json<Settings>()).toEqual({ ...DEFAULT_SETTINGS, workDurationMin: 50, dialBackground: 'ocean' })

    const { rows } = await t.pool.query<{ key: string }>(
      'SELECT key FROM user_settings WHERE user_id = $1 ORDER BY key',
      [carolId]
    )
    expect(rows.map((r) => r.key)).toEqual(['dialBackground', 'workDurationMin'])

    expect((await call(carol, 'PATCH', '/settings', { workDurationMin: 999 })).statusCode).toBe(400)
    expect((await call(carol, 'PATCH', '/settings', { chimeSound: 'foghorn' })).statusCode).toBe(400)
    expect((await call(carol, 'PATCH', '/settings', {})).json<Settings>().workDurationMin).toBe(50)
  })

  it("doesn't let a device with an old copy undo another device's change", async () => {
    const dave = (await createSignedInUser(t.db)).headers
    // Device A changes the work duration; device B, still holding the defaults, changes the chime.
    await call(dave, 'PATCH', '/settings', { workDurationMin: 40 })
    const afterB = await call(dave, 'PATCH', '/settings', { chimeSound: 'digital' })
    expect(afterB.json<Settings>()).toMatchObject({ workDurationMin: 40, chimeSound: 'digital' })
  })
})

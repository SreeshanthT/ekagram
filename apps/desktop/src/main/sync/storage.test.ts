import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  DEFAULT_SETTINGS,
  type CalendarEvent,
  type Note,
  type SyncChange,
  type SyncMutation,
  type Task
} from '@ekagram/contract'
import { MemoryStorage, SyncEngine, mutationRecordId } from '@ekagram/sync-client'
import { FakeNetwork, FakeServer } from '@ekagram/sync-client/testing'

vi.mock('electron', () => ({
  app: { getPath: vi.fn() }
}))
// Keep the deliberate failures below out of the real app log.
vi.mock('../logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))

import { app } from 'electron'
import * as db from '../db'
import { createSqliteSyncStorage } from './storage'

let dir: string
let remoteChanges = 0

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ekagram-sync-test-'))
  vi.mocked(app.getPath).mockReturnValue(dir)
  await db.initDb()
  remoteChanges = 0
})

afterEach(() => {
  db.setLocalChangeListener(null)
  db.closeDb()
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // Windows may hold the sqlite file briefly; a leftover temp dir is harmless.
  }
})

const storage = () => createSqliteSyncStorage(() => remoteChanges++)
const outbox = async () => (await storage().peekOutbox(1000)) as SyncMutation[]
const summary = (ms: SyncMutation[]) => ms.map((m) => `${m.op} ${m.entity} ${mutationRecordId(m)}`)
/** Acknowledges everything queued so far, as a successful push would. */
const drainOutbox = async () => storage().removeFromOutbox((await outbox()).map((m) => m.mutationId))

describe('queueing local writes', () => {
  it('queues nothing in local mode', async () => {
    await db.createTask({ title: 'Local only', dueDate: '2026-01-01' })
    await db.saveSettings({ ...db.getSettings(), workDurationMin: 50 })
    expect(await outbox()).toEqual([])
  })

  it('queues every kind of write once sync is on, in order', async () => {
    db.enableSync('alice', 'alice@example.com')
    const notified = vi.fn()
    db.setLocalChangeListener(notified)

    const task = await db.createTask({ title: 'Write report', dueDate: '2026-01-01' })
    await db.updateTask(task.id, { title: 'Write the report' })
    await db.incrementCompletedPomodoro(task.id)
    await db.softDeleteTask(task.id)
    await db.restoreTask(task.id)
    await db.deleteTask(task.id)
    const project = await db.createProject({ name: 'Thesis', color: '#4f46e5' })
    const session = await db.addFocusSession({
      taskId: null,
      startedAt: '2026-01-01T09:00:00.000Z',
      durationSeconds: 1500
    })
    const filter = await db.createSavedFilter({ name: 'Writing', tags: ['writing'] })
    await db.deleteSavedFilter(filter.id)
    await db.saveSettings({ ...db.getSettings(), workDurationMin: 50 })

    expect(summary(await outbox())).toEqual([
      `upsert task ${task.id}`,
      `upsert task ${task.id}`,
      `upsert task ${task.id}`,
      `delete task ${task.id}`,
      `upsert task ${task.id}`,
      `delete task ${task.id}`,
      `upsert project ${project.id}`,
      `upsert focusSession ${session.id}`,
      `upsert savedFilter ${filter.id}`,
      `delete savedFilter ${filter.id}`,
      'upsert setting workDurationMin'
    ])
    expect(notified).toHaveBeenCalledTimes(11)
    const [first] = await outbox()
    expect(first).toMatchObject({ op: 'upsert', entity: 'task', data: { id: task.id, title: 'Write report' } })
  })

  it('queues both tasks of a recurring completion, and nothing for no-op writes', async () => {
    db.enableSync('alice', 'alice@example.com')
    const task = await db.createTask({ title: 'Water plants', dueDate: '2026-01-01', recurrence: { type: 'daily' } })
    const result = await db.completeRecurringTask(task.id, '2026-01-01T10:00:00.000Z', {
      title: 'Water plants',
      dueDate: '2026-01-02',
      recurrence: { type: 'daily' }
    })
    await db.updateTask(task.id, {}) // nothing changes
    await db.saveSettings(db.getSettings()) // nothing changes
    await db.deleteSavedFilter('missing')
    expect(summary(await outbox())).toEqual([
      `upsert task ${task.id}`,
      `upsert task ${task.id}`,
      `upsert task ${result!.nextTask.id}`
    ])
  })

  it('pushes the unlinking of live tasks when a project is deleted, but never revives deleted ones', async () => {
    const project = await db.createProject({ name: 'Old', color: '#4f46e5' })
    const live = await db.createTask({ title: 'Live', dueDate: '2026-01-01', projectId: project.id })
    const gone = await db.createTask({ title: 'Gone', dueDate: '2026-01-01', projectId: project.id })
    await db.deleteTask(gone.id)
    db.enableSync('alice', 'alice@example.com')
    await drainOutbox() // the initial upload of everything (tested separately)
    await db.deleteProject(project.id)
    const queued = await outbox()
    expect(summary(queued)).toEqual([`delete project ${project.id}`, `upsert task ${live.id}`])
    expect((queued[1] as Extract<SyncMutation, { entity: 'task' }>).data.projectId).toBeNull()
  })

  it('returns to local mode on sign-out, keeping every record', async () => {
    db.enableSync('alice', 'alice@example.com')
    await db.createTask({ title: 'Kept', dueDate: '2026-01-01' })
    await storage().applyChanges([], '42')
    db.disableSync()
    expect(db.isSyncEnabled()).toBe(false)
    expect(await outbox()).toEqual([])
    expect(await storage().getCursor()).toBe('0')
    expect(db.getTasks().map((t) => t.title)).toEqual(['Kept'])
  })
})

function remoteTask(id: string, updatedAt: string, title = 'Remote'): Task {
  return {
    id,
    title,
    dueDate: '2026-01-01',
    completed: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    estimatedPomodoros: 2,
    completedPomodoros: 1,
    priority: true,
    subtasks: [{ id: 's1', title: 'Step', completed: false }],
    recurrence: { type: 'weekly' },
    projectId: 'p1',
    tags: ['remote'],
    order: 5,
    updatedAt
  }
}

const change = (data: Task, version = '1'): SyncChange => ({
  entity: 'task',
  id: data.id,
  version,
  updatedAt: data.updatedAt,
  deleted: false,
  data
})

describe('signing in and out', () => {
  it('uploads everything made in local mode when sync is switched on, deletions included', async () => {
    const task = await db.createTask({ title: 'Made offline', dueDate: '2026-01-01' })
    const gone = await db.createTask({ title: 'Deleted offline', dueDate: '2026-01-01' })
    await db.deleteTask(gone.id)
    const project = await db.createProject({ name: 'Thesis', color: '#4f46e5' })
    const session = await db.addFocusSession({
      taskId: task.id,
      startedAt: '2026-01-01T09:00:00.000Z',
      durationSeconds: 60
    })
    const filter = await db.createSavedFilter({ name: 'Writing', tags: ['writing'] })
    await db.saveSettings({ ...db.getSettings(), workDurationMin: 50 })
    const notified = vi.fn()
    db.setLocalChangeListener(notified)

    db.enableSync('alice', 'alice@example.com')

    expect(summary(await outbox()).sort()).toEqual(
      [
        `upsert task ${task.id}`,
        `delete task ${gone.id}`,
        `upsert project ${project.id}`,
        `upsert focusSession ${session.id}`,
        `upsert savedFilter ${filter.id}`,
        'upsert setting workDurationMin'
      ].sort()
    )
    expect(notified).toHaveBeenCalledOnce()
  })

  it('keeps edits made while signed out when signing in again, even against older server copies', async () => {
    db.enableSync('alice', 'alice@example.com')
    const task = await db.createTask({ title: 'Synced', dueDate: '2026-01-01' })
    await drainOutbox()
    db.disableSync()
    await db.updateTask(task.id, { title: 'Edited while signed out' })

    db.enableSync('alice', 'alice@example.com')
    // The full pull after signing in brings the server's older copy.
    await storage().applyChanges(
      [change({ ...db.getTasks()[0], title: 'Synced', updatedAt: '2026-01-01T00:00:00.000Z' })],
      '9'
    )
    expect(db.getTasks()[0].title).toBe('Edited while signed out')
    expect(summary(await outbox())).toContain(`upsert task ${task.id}`)
  })

  it('ignores an engine that is still finishing after sign-out', async () => {
    db.enableSync('alice', 'alice@example.com')
    const s = storage()
    db.disableSync()
    await s.applyChanges([change(remoteTask('late', '2026-01-02T00:00:00.000Z'))], '77')
    await s.beginReset()
    expect(db.getTasks()).toEqual([])
    expect(await s.getCursor()).toBe('0')
  })

  it("doesn't fail a committed write when the change listener throws", async () => {
    db.enableSync('alice', 'alice@example.com')
    db.setLocalChangeListener(() => {
      throw new Error('engine not ready')
    })
    const task = await db.createTask({ title: 'Saved anyway', dueDate: '2026-01-01' })
    expect(db.getTasks().map((t) => t.id)).toEqual([task.id])
  })
})

describe('edit timestamps', () => {
  it('never gives two writes to a record the same time', async () => {
    db.enableSync('alice', 'alice@example.com')
    const task = await db.createTask({ title: 'Fast', dueDate: '2026-01-01' })
    const a = await db.updateTask(task.id, { completed: true })
    const b = await db.incrementCompletedPomodoro(task.id)
    expect(Date.parse(a!.updatedAt)).toBeGreaterThan(Date.parse(task.updatedAt))
    expect(Date.parse(b!.updatedAt)).toBeGreaterThan(Date.parse(a!.updatedAt))
  })

  it('stamps a local edit after a pulled copy from a device whose clock runs ahead', async () => {
    db.enableSync('alice', 'alice@example.com')
    await drainOutbox()
    const future = new Date(Date.now() + 60 * 60_000).toISOString()
    await storage().applyChanges([change(remoteTask('t1', future))], '1')
    const edited = await db.updateTask('t1', { title: 'Edited here' })
    expect(Date.parse(edited!.updatedAt)).toBeGreaterThan(Date.parse(future))

    await db.softDeleteTask('t1')
    const queued = await outbox()
    expect(summary(queued)).toEqual(['upsert task t1', 'delete task t1'])
    expect(Date.parse((queued[1] as Extract<SyncMutation, { op: 'delete' }>).updatedAt)).toBeGreaterThan(
      Date.parse(edited!.updatedAt)
    )
  })
})

describe('applying pulled changes', () => {
  it('writes every entity, tombstones deletions and stores the cursor, without queueing', async () => {
    db.enableSync('alice', 'alice@example.com')
    const t = remoteTask('t1', '2026-01-02T00:00:00.000Z')
    await storage().applyChanges(
      [
        change(t),
        {
          entity: 'project',
          id: 'p1',
          version: '2',
          updatedAt: t.updatedAt,
          deleted: false,
          data: { id: 'p1', name: 'Remote project', color: '#123456', createdAt: t.createdAt, updatedAt: t.updatedAt }
        },
        {
          entity: 'focusSession',
          id: 'f1',
          version: '3',
          updatedAt: t.updatedAt,
          deleted: false,
          data: { id: 'f1', taskId: 't1', startedAt: t.updatedAt, durationSeconds: 1500, updatedAt: t.updatedAt }
        },
        {
          entity: 'savedFilter',
          id: 'sf1',
          version: '4',
          updatedAt: t.updatedAt,
          deleted: false,
          data: { id: 'sf1', name: 'Remote filter', tags: ['remote'], updatedAt: t.updatedAt }
        },
        {
          entity: 'setting',
          id: 'chimeSound',
          version: '5',
          updatedAt: t.updatedAt,
          deleted: false,
          data: { key: 'chimeSound', value: 'digital', updatedAt: t.updatedAt }
        }
      ],
      '5'
    )
    expect(db.getTasks()).toEqual([t])
    expect(db.getProjects().map((p) => p.name)).toEqual(['Remote project'])
    expect(db.getSessions().map((s) => s.id)).toEqual(['f1'])
    expect(db.getSavedFilters().map((f) => f.name)).toEqual(['Remote filter'])
    expect(db.getSettings().chimeSound).toBe('digital')
    expect(await storage().getCursor()).toBe('5')
    expect(await outbox()).toEqual([])
    expect(remoteChanges).toBe(1)

    await storage().applyChanges(
      [{ entity: 'task', id: 't1', version: '6', updatedAt: '2026-01-03T00:00:00.000Z', deleted: true, data: null }],
      '6'
    )
    expect(db.getTasks()).toEqual([])
  })

  it('keeps a newer local edit that is still queued, but not one already pushed', async () => {
    db.enableSync('alice', 'alice@example.com')
    const local = await db.createTask({ title: 'Local', dueDate: '2026-01-01' })
    const older = remoteTask(local.id, '2000-01-01T00:00:00.000Z', 'Older remote')
    await storage().applyChanges([change(older)], '1')
    expect(db.getTasks()[0].title).toBe('Local')

    // Once pushed, the server's copy wins even with an older timestamp (it clamps fast clocks).
    await storage().removeFromOutbox((await outbox()).map((m) => m.mutationId))
    await storage().applyChanges([change(older)], '2')
    expect(db.getTasks()[0].title).toBe('Older remote')
  })

  it('removes what a resync did not confirm, except records with queued changes', async () => {
    db.enableSync('alice', 'alice@example.com')
    await storage().applyChanges(
      [change(remoteTask('kept', '2026-01-02T00:00:00.000Z')), change(remoteTask('gone', '2026-01-02T00:00:00.000Z'))],
      '2'
    )
    const draft = await db.createTask({ title: 'Draft', dueDate: '2026-01-01' })
    const s = storage()
    await s.beginReset()
    await s.applyChanges([change(remoteTask('kept', '2026-01-02T00:00:00.000Z'))], '9', { completeReset: true })
    expect(
      db
        .getTasks()
        .map((t) => t.id)
        .sort()
    ).toEqual(['kept', draft.id].sort())
  })
})

describe('records held back for a plan limit', () => {
  it('keeps them through a resync, counts them, and queues them again on request', async () => {
    db.enableSync('alice', 'alice@example.com')
    const project = await db.createProject({ name: 'Sixth', color: '#4f46e5' })
    await drainOutbox()
    db.holdRecord('project', project.id)
    expect(db.heldCounts()).toEqual({ project: 1 })

    // A resync doesn't confirm it (the server never had it), but it stays.
    const s = storage()
    await s.beginReset()
    await s.applyChanges([], '9', { completeReset: true })
    expect(db.getProjects().map((p) => p.id)).toEqual([project.id])

    const notified = vi.fn()
    db.setLocalChangeListener(notified)
    expect(db.requeueHeld({ task: null })).toBe(0)
    expect(db.requeueHeld({ project: null })).toBe(1)
    expect(summary(await outbox())).toEqual([`upsert project ${project.id}`])
    expect(notified).toHaveBeenCalledOnce()
    expect(db.heldCounts()).toEqual({})
  })

  it('queues only as many as there is room for, oldest first', async () => {
    db.enableSync('alice', 'alice@example.com')
    const held: { id: string }[] = []
    for (const name of ['First', 'Second', 'Third']) {
      const p = await db.createProject({ name, color: '#4f46e5' })
      db.holdRecord('project', p.id)
      held.push(p)
    }
    await drainOutbox()
    expect(db.requeueHeld({ project: 2 })).toBe(2)
    expect(summary(await outbox())).toEqual([`upsert project ${held[0].id}`, `upsert project ${held[1].id}`])
    expect(db.heldCounts()).toEqual({ project: 1 })
    expect(db.requeueHeld({ project: 0 })).toBe(0)
  })

  it('stops holding a record once the server has it, or once it is deleted here', async () => {
    db.enableSync('alice', 'alice@example.com')
    const project = await db.createProject({ name: 'Held', color: '#4f46e5' })
    const other = await db.createProject({ name: 'Also held', color: '#4f46e5' })
    db.holdRecord('project', project.id)
    db.holdRecord('project', other.id)
    const at = '2026-01-02T00:00:00.000Z'
    await storage().applyChanges(
      [
        {
          entity: 'project',
          id: project.id,
          version: '3',
          updatedAt: at,
          deleted: false,
          data: { id: project.id, name: 'Held', color: '#4f46e5', createdAt: at, updatedAt: at }
        }
      ],
      '3'
    )
    await db.deleteProject(other.id)
    expect(db.heldCounts()).toEqual({})
  })

  it('forgets held records on sign-out (signing in again uploads everything anyway)', async () => {
    db.enableSync('alice', 'alice@example.com')
    const project = await db.createProject({ name: 'Held', color: '#4f46e5' })
    db.holdRecord('project', project.id)
    db.disableSync()
    expect(db.heldCounts()).toEqual({})
  })
})

describe('syncing through the engine', () => {
  it('converges with another device through a server', async () => {
    db.enableSync('alice', 'alice@example.com')
    const server = new FakeServer()
    const desktop = new SyncEngine({ storage: storage(), transport: new FakeNetwork(server) })
    const phoneStorage = new MemoryStorage()
    const phone = new SyncEngine({ storage: phoneStorage, transport: new FakeNetwork(server) })

    const task = await db.createTask({ title: 'From desktop', dueDate: '2026-01-01' })
    await db.saveSettings({ ...db.getSettings(), workDurationMin: 45 })
    await desktop.syncNow()
    await phone.syncNow()
    expect([...phoneStorage.live('task').keys()]).toEqual([task.id])

    const edited = { ...(phoneStorage.live('task').get(task.id) as Task), title: 'Edited on phone' }
    phoneStorage.write({
      mutationId: 'phone-1',
      op: 'upsert',
      entity: 'task',
      data: { ...edited, updatedAt: new Date(Date.now() + 1000).toISOString() }
    })
    await phone.syncNow()
    await desktop.syncNow()
    expect(db.getTasks().map((t) => t.title)).toEqual(['Edited on phone'])
    expect(db.getSettings().workDurationMin).toBe(45)
    expect(await outbox()).toEqual([])
  })
})

describe('events', () => {
  const standup = {
    title: 'Standup',
    allDay: false,
    start: '2026-10-05T09:00',
    end: '2026-10-05T09:15',
    timeZone: 'America/New_York'
  }

  it('queues event writes, a series delete with its overrides, and applies pulled events', async () => {
    db.enableSync('alice', 'alice@example.com')
    const series = await db.createEvent({ ...standup, rrule: 'FREQ=DAILY' })
    const override = await db.createEvent({
      ...standup,
      start: '2026-10-06T10:00',
      end: '2026-10-06T10:15',
      recurringEventId: series.id,
      originalStart: '2026-10-06T09:00'
    })
    await db.updateEvent(series.id, { exdates: ['2026-10-07T09:00'] })
    await db.deleteEvent(series.id)
    const queued = summary(await outbox())
    expect(queued.slice(0, 3)).toEqual([
      `upsert event ${series.id}`,
      `upsert event ${override.id}`,
      `upsert event ${series.id}`
    ])
    // The series and its override are deleted together (in either order).
    expect(queued.slice(3).sort()).toEqual([`delete event ${override.id}`, `delete event ${series.id}`].sort())

    const remote: CalendarEvent = {
      ...series,
      id: 'remote',
      title: 'From the web',
      exdates: [],
      updatedAt: '2026-10-02T00:00:00.000Z'
    }
    await storage().applyChanges(
      [{ entity: 'event', id: 'remote', version: '1', updatedAt: remote.updatedAt, deleted: false, data: remote }],
      '1'
    )
    expect(db.getEvents()).toEqual([remote])
  })

  it('syncs events with another device, wall time and zone unchanged', async () => {
    db.enableSync('alice', 'alice@example.com')
    const server = new FakeServer()
    const desktop = new SyncEngine({ storage: storage(), transport: new FakeNetwork(server) })
    const webStorage = new MemoryStorage()
    const web = new SyncEngine({ storage: webStorage, transport: new FakeNetwork(server) })

    const event = await db.createEvent({ ...standup, reminders: [5, 30] })
    await desktop.syncNow()
    await web.syncNow()
    expect(webStorage.live('event').get(event.id)).toEqual(event)

    webStorage.write({
      mutationId: 'web-1',
      op: 'upsert',
      entity: 'event',
      data: {
        ...event,
        start: '2026-10-05T09:30',
        end: '2026-10-05T09:45',
        updatedAt: new Date(Date.now() + 1000).toISOString()
      }
    })
    await web.syncNow()
    await desktop.syncNow()
    expect(db.getEvents()[0]).toMatchObject({ start: '2026-10-05T09:30', timeZone: 'America/New_York' })
  })
})

describe('notes', () => {
  it('queues note writes and applies pulled notes, deletions included', async () => {
    db.enableSync('alice', 'alice@example.com')
    const note = await db.createNote({ kind: 'note', title: 'Local', body: '' })
    await db.updateNote(note.id, { pinned: true })
    await db.deleteNote(note.id)
    expect(summary(await outbox())).toEqual([
      `upsert note ${note.id}`,
      `upsert note ${note.id}`,
      `delete note ${note.id}`
    ])

    const remote: Note = {
      id: 'n1',
      kind: 'sticky',
      title: '',
      body: 'From the web',
      color: '#ffd54f',
      pinned: false,
      taskId: null,
      eventId: null,
      order: 3,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z'
    }
    const pulled = (version: string, deleted: boolean): SyncChange => ({
      entity: 'note',
      id: 'n1',
      version,
      updatedAt: deleted ? '2026-01-03T00:00:00.000Z' : remote.updatedAt,
      deleted,
      data: deleted ? null : remote
    })
    await storage().applyChanges([pulled('1', false)], '1')
    expect(db.getNotes()).toEqual([remote])
    await storage().applyChanges([pulled('2', true)], '2')
    expect(db.getNotes()).toEqual([])
  })

  it("writes nothing for an edit that changes nothing, so a stale copy can't win", async () => {
    db.enableSync('alice', 'alice@example.com')
    const note = await db.createNote({ kind: 'note', title: 'Same', body: 'Body' })
    await drainOutbox()
    expect(await db.updateNote(note.id, { title: 'Same', body: 'Body' })).toEqual(note)
    expect(await db.updateNote(note.id, {})).toEqual(note)
    expect(await outbox()).toEqual([])
  })

  it('counts notes as local data, so signing in never discards them unasked', async () => {
    expect(db.hasLocalData()).toBe(false)
    await db.createNote({ kind: 'sticky', title: '', body: 'Only this' })
    expect(db.hasLocalData()).toBe(true)
    expect(db.countLocalRecords()).toBe(1)
  })

  it('syncs sticky notes with another device through a server', async () => {
    db.enableSync('alice', 'alice@example.com')
    const server = new FakeServer()
    const desktop = new SyncEngine({ storage: storage(), transport: new FakeNetwork(server) })
    const webStorage = new MemoryStorage()
    const web = new SyncEngine({ storage: webStorage, transport: new FakeNetwork(server) })

    const sticky = await db.createNote({ kind: 'sticky', title: '', body: 'Buy milk', color: '#ffd54f' })
    await desktop.syncNow()
    await web.syncNow()
    expect(webStorage.live('note').get(sticky.id)).toEqual(sticky)

    webStorage.write({
      mutationId: 'web-1',
      op: 'upsert',
      entity: 'note',
      data: { ...sticky, body: 'Buy oat milk', updatedAt: new Date(Date.now() + 1000).toISOString() }
    })
    await web.syncNow()
    await desktop.syncNow()
    expect(db.getNotes().map((n) => n.body)).toEqual(['Buy oat milk'])
  })
})

describe('first sign-in helpers', () => {
  it('counts what a user would lose, and resets everything but device-local state', async () => {
    await db.createTask({ title: 'One', dueDate: '2026-01-01' })
    const gone = await db.createTask({ title: 'Deleted', dueDate: '2026-01-01' })
    await db.deleteTask(gone.id)
    await db.createProject({ name: 'P', color: '#4f46e5' })
    await db.saveSettings({ ...db.getSettings(), workDurationMin: 50 })
    await db.setOnboardingCompleted()
    expect(db.countLocalRecords()).toBe(2)

    db.enableSync('alice', 'alice@example.com')
    db.resetLocalData()
    expect(db.countLocalRecords()).toBe(0)
    expect(db.getSettings()).toEqual(DEFAULT_SETTINGS)
    expect(db.isSyncEnabled()).toBe(false)
    expect(db.getSyncAccountId()).toBeNull()
    expect(db.getSyncAccountEmail()).toBeNull()
    expect(await outbox()).toEqual([])
    expect(db.getOnboardingCompleted()).toBe(true)
  })

  it('keeps the owning account’s email with its id, past sign-out, and lets it go with it (#239)', () => {
    db.enableSync('alice', 'alice@example.com')
    db.disableSync()
    expect(db.getSyncAccountId()).toBe('alice')
    expect(db.getSyncAccountEmail()).toBe('alice@example.com')
    db.enableSync('bob', 'bob@example.com')
    expect(db.getSyncAccountEmail()).toBe('bob@example.com')
    db.releaseSyncAccount()
    expect(db.getSyncAccountId()).toBeNull()
    expect(db.getSyncAccountEmail()).toBeNull()
  })
})

describe('migrating a large local database', () => {
  it('uploads 10,000 tasks exactly once, through a lost response and an app restart', async () => {
    // Setup in one transaction: 10,000 separate commits would measure the disk, not the migration.
    db.runInTransaction(() => {
      for (let i = 0; i < 10_000; i++) void db.createTask({ title: `Task ${i}`, dueDate: '2026-01-01' })
    })
    expect(db.countLocalRecords()).toBe(10_000)
    const started = Date.now()
    db.enableSync('alice', 'alice@example.com')
    const queueing = Date.now() - started
    expect(await storage().outboxSize()).toBe(10_000)

    const server = new FakeServer()
    const network = new FakeNetwork(server)
    // The third batch reaches the server but its answer is lost; then the app "quits".
    const first = new SyncEngine({ storage: storage(), transport: network })
    let pushes = 0
    const realPush = network.push.bind(network)
    network.push = async (mutations) => {
      pushes++
      if (pushes === 3) {
        await realPush(mutations)
        return { ok: false, kind: 'network' }
      }
      return realPush(mutations)
    }
    await first.syncNow()
    first.stop()
    expect(await storage().outboxSize()).toBe(9_000) // two batches acknowledged, the third not

    // Restart: a new engine over the same database picks up the outbox where it was.
    const second = new SyncEngine({ storage: storage(), transport: network })
    await second.syncNow()
    const migration = Date.now() - started
    console.log(`10k migration: queued in ${queueing} ms, uploaded and pulled back in ${migration} ms`)

    expect(await storage().outboxSize()).toBe(0)
    const uploaded = server.applied.filter((m) => m.entity === 'task')
    expect(uploaded).toHaveLength(10_000)
    expect(new Set(uploaded.map(mutationRecordId)).size).toBe(10_000)
    expect(server.live('task').size).toBe(10_000)
    expect(db.getTasks()).toHaveLength(10_000)
    expect(second.getStatus().state).toBe('idle')
    expect(queueing).toBeLessThan(10_000)
    expect(migration).toBeLessThan(60_000)
  }, 120_000)
})

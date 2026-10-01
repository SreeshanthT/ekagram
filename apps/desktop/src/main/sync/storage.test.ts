import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { SyncChange, SyncMutation, Task } from '@ekagram/contract'
import { MemoryStorage, SyncEngine } from '@ekagram/sync-client'
import { FakeNetwork, FakeServer } from '@ekagram/sync-client/testing'

vi.mock('electron', () => ({
  app: { getPath: vi.fn() }
}))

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
const summary = (ms: SyncMutation[]) =>
  ms.map(
    (m) =>
      `${m.op} ${m.entity} ${m.op === 'delete' ? m.id : m.entity === 'setting' ? m.data.key : (m.data as { id: string }).id}`
  )

describe('queueing local writes', () => {
  it('queues nothing in local mode', async () => {
    await db.createTask({ title: 'Local only', dueDate: '2026-01-01' })
    await db.saveSettings({ ...db.getSettings(), workDurationMin: 50 })
    expect(await outbox()).toEqual([])
  })

  it('queues every kind of write once sync is on, in order', async () => {
    db.enableSync()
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
    db.enableSync()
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
    db.enableSync()
    await db.deleteProject(project.id)
    const queued = await outbox()
    expect(summary(queued)).toEqual([`delete project ${project.id}`, `upsert task ${live.id}`])
    expect((queued[1] as Extract<SyncMutation, { entity: 'task' }>).data.projectId).toBeNull()
  })

  it('returns to local mode on sign-out, keeping every record', async () => {
    db.enableSync()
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

describe('applying pulled changes', () => {
  it('writes every entity, tombstones deletions and stores the cursor, without queueing', async () => {
    db.enableSync()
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
    db.enableSync()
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
    db.enableSync()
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

describe('syncing through the engine', () => {
  it('converges with another device through a server', async () => {
    db.enableSync()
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

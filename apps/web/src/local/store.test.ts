import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@ekagram/contract/constants'
import Dexie from 'dexie'
import { openLocalDatabase, type LocalDatabase } from './db'
import { createLocalStore } from './store'

let db: LocalDatabase
let n = 0

function setup(clock = { t: Date.parse('2026-10-02T09:00:00.000Z') }) {
  db = openLocalDatabase(`test-${++n}`)
  const onWrite = vi.fn()
  const store = createLocalStore(db, { now: () => clock.t, onWrite })
  return { store, clock, onWrite }
}

afterEach(async () => {
  db.close()
  await db.delete()
})

const task = (title: string) => ({ title, dueDate: '2026-10-02' })

describe('local store', () => {
  it('keeps tasks across a reopen, in the contract shape', async () => {
    const { store } = setup()
    const created = await store.tasks.create({ ...task('Write report'), tags: ['work'], estimatedPomodoros: 3 })
    expect(created).toMatchObject({
      title: 'Write report',
      completed: false,
      completedPomodoros: 0,
      estimatedPomodoros: 3,
      tags: ['work'],
      projectId: null,
      recurrence: null
    })
    expect(created).not.toHaveProperty('deletedAt')

    // A new page on the same database (a reload).
    const reopened = createLocalStore(db)
    expect(await reopened.tasks.getAll()).toEqual([created])
  })

  it('stamps every edit later than the last, even within one millisecond', async () => {
    const { store } = setup()
    const created = await store.tasks.create(task('A'))
    const a = await store.tasks.update(created.id, { title: 'B' })
    const b = await store.tasks.update(created.id, { completed: true })
    expect(Date.parse(a!.updatedAt)).toBeGreaterThan(Date.parse(created.updatedAt))
    expect(Date.parse(b!.updatedAt)).toBeGreaterThan(Date.parse(a!.updatedAt))
    expect(b).toMatchObject({ title: 'B', completed: true })
  })

  it('restores a deleted task while its undo window is open, and not after it is final', async () => {
    const { store } = setup()
    const t = await store.tasks.create(task('Undo me'))
    await store.tasks.delete(t.id)
    expect(await store.tasks.getAll()).toEqual([])
    expect((await store.tasks.restore(t.id))?.id).toBe(t.id)
    expect(await store.tasks.getAll()).toHaveLength(1)

    await store.tasks.delete(t.id)
    await store.tasks.purge(t.id)
    expect(await store.tasks.restore(t.id)).toBeNull()
    // A tombstone stays (for sync later), but reads never return it.
    expect((await db.tasks.get(t.id))?.deletedAt).not.toBeNull()
  })

  it('completes a recurring task and creates the next one together', async () => {
    const { store } = setup()
    const t = await store.tasks.create({ ...task('Daily'), recurrence: { type: 'daily' } })
    const result = await store.tasks.completeRecurring(t.id, '2026-10-02T10:00:00.000Z', {
      ...task('Daily'),
      dueDate: '2026-10-03',
      recurrence: { type: 'daily' }
    })
    expect(result?.completedTask).toMatchObject({ completed: true, completedAt: '2026-10-02T10:00:00.000Z' })
    expect(result?.nextTask).toMatchObject({ dueDate: '2026-10-03', completed: false })
    expect(await store.tasks.getAll()).toHaveLength(2)
    expect(await store.tasks.completeRecurring('missing', 'x', task('y'))).toBeNull()
  })

  it('unlinks tasks when their project is deleted', async () => {
    const { store } = setup()
    const p = await store.projects.create({ name: 'Thesis', color: '#4f46e5' })
    const t = await store.tasks.create({ ...task('Chapter 1'), projectId: p.id })
    await store.projects.delete(p.id)
    expect(await store.projects.getAll()).toEqual([])
    expect((await store.tasks.getAll()).find((x) => x.id === t.id)?.projectId).toBeNull()
  })

  it('stores only changed settings, over the defaults', async () => {
    const { store } = setup()
    expect(await store.settings.get()).toEqual(DEFAULT_SETTINGS)
    const saved = await store.settings.save({ ...DEFAULT_SETTINGS, workDurationMin: 50 })
    expect(saved.workDurationMin).toBe(50)
    expect((await db.settings.toArray()).map((r) => r.key)).toEqual(['workDurationMin'])
    // Back to the default: kept as an explicit change, so it syncs later.
    await store.settings.save({ ...DEFAULT_SETTINGS })
    expect(await db.settings.get('workDurationMin')).toMatchObject({ value: DEFAULT_SETTINGS.workDurationMin })
  })

  it('lists filters in creation order and records focus sessions', async () => {
    const { store } = setup()
    await store.filters.create({ name: 'Second', tags: ['b'] })
    const first = await store.filters.create({ name: 'Third', tags: ['c'] })
    expect((await store.filters.getAll()).map((f) => f.name)).toEqual(['Second', 'Third'])
    await store.filters.delete(first.id)
    expect((await store.filters.getAll()).map((f) => f.name)).toEqual(['Second'])

    const s = await store.sessions.add({ taskId: null, startedAt: '2026-10-02T09:00:00.000Z', durationSeconds: 1500 })
    expect(await store.sessions.getAll()).toEqual([s])
  })

  it('purges tombstones older than 30 days, and keeps newer ones', async () => {
    const { store, clock } = setup()
    const old = await store.tasks.create(task('Old'))
    await store.tasks.purge(old.id)
    clock.t += 31 * 24 * 60 * 60 * 1000
    const recent = await store.tasks.create(task('Recent'))
    await store.tasks.purge(recent.id)
    await store.purgeExpiredTombstones()
    expect(await db.tasks.get(old.id)).toBeUndefined()
    expect(await db.tasks.get(recent.id)).toBeDefined()
  })

  it('tells the page about every write, and remembers onboarding', async () => {
    const { store, onWrite } = setup()
    await store.tasks.create(task('A'))
    await store.projects.create({ name: 'P', color: '#000000' })
    expect(onWrite).toHaveBeenCalledTimes(2)
    expect(await store.onboarding.getCompleted()).toBe(false)
    await store.onboarding.complete()
    expect(await store.onboarding.getCompleted()).toBe(true)
  })
})

describe('notes', () => {
  it('creates, edits, orders and deletes notes, keeping them across a reopen', async () => {
    const { store, clock } = setup()
    const a = await store.notes.create({ kind: 'note', title: 'Ideas', body: '# Plan' })
    clock.t += 1000
    const b = await store.notes.create({ kind: 'sticky', title: '', body: 'Call Sam', color: '#ffd54f' })
    expect(a).toMatchObject({ kind: 'note', color: null, pinned: false, taskId: null, eventId: null })
    expect((await store.notes.getAll()).map((x) => x.id)).toEqual([a.id, b.id])

    const moved = await store.notes.update(b.id, { order: a.order - 1, pinned: true })
    expect(moved).toMatchObject({ pinned: true, body: 'Call Sam' })
    expect(Date.parse(moved!.updatedAt)).toBeGreaterThan(Date.parse(b.updatedAt))
    expect((await store.notes.getAll()).map((x) => x.id)).toEqual([b.id, a.id])

    await store.notes.delete(a.id)
    expect(await store.notes.update(a.id, { title: 'Back?' })).toBeNull()
    db.close()
    db = openLocalDatabase(db.name)
    const reopened = createLocalStore(db)
    expect(await reopened.notes.getAll()).toEqual([moved])
  })
})

describe('note rules', () => {
  it('takes only note fields, trims titles, and refuses what the server would', async () => {
    const { store } = setup()
    const note = await store.notes.create({ kind: 'note', title: '  Ideas  ', body: '' })
    expect(note.title).toBe('Ideas')
    const edited = await store.notes.update(note.id, { title: ' New ', id: 'other', createdAt: 'x' } as never)
    expect(edited).toMatchObject({ id: note.id, title: 'New', createdAt: note.createdAt })

    await expect(store.notes.create({ kind: 'note', title: 'x'.repeat(201), body: '' })).rejects.toThrow('title')
    await expect(store.notes.update(note.id, { body: 'x'.repeat(50_001) })).rejects.toThrow('body')
    await expect(store.notes.update(note.id, { color: 'red' })).rejects.toThrow('color')
    await expect(store.notes.create({ kind: 'board' as never, title: '', body: '' })).rejects.toThrow('kind')
    expect(await store.notes.getAll()).toEqual([edited])
  })

  it('writes nothing for an edit that changes nothing', async () => {
    const { store, onWrite } = setup()
    const note = await store.notes.create({ kind: 'note', title: 'Same', body: '' })
    onWrite.mockClear()
    expect(await store.notes.update(note.id, { title: 'Same', body: '' })).toEqual(note)
    expect(await store.notes.update(note.id, {})).toEqual(note)
    expect(onWrite).not.toHaveBeenCalled()
  })

  it('breaks ties in order by id, as the desktop does', async () => {
    const { store } = setup()
    const made = []
    for (let i = 0; i < 4; i++) made.push(await store.notes.create({ kind: 'sticky', title: '', body: '', order: 1 }))
    const ids = made.map((x) => x.id).sort()
    expect((await store.notes.getAll()).map((x) => x.id)).toEqual(ids)
  })
})

describe('upgrading the database', () => {
  it('adds notes to a database from before them, keeping its data', async () => {
    const name = `upgrade-${++n}`
    const old = new Dexie(name)
    old.version(1).stores({
      tasks: 'id, deletedAt, projectId',
      projects: 'id, deletedAt',
      sessions: 'id, deletedAt',
      filters: 'id, deletedAt, createdAt',
      settings: 'key',
      kv: 'key'
    })
    old.version(2).stores({
      outbox: '++seq, mutationId, [entity+recordId]',
      unconfirmed: 'key',
      held: '[entity+recordId], entity, [entity+heldAt]'
    })
    await old.table('tasks').put({ id: 't1', title: 'Kept', deletedAt: null })
    old.close()

    db = openLocalDatabase(name)
    const store = createLocalStore(db)
    expect((await store.tasks.getAll()).map((t) => t.title)).toEqual(['Kept'])
    expect(await store.notes.getAll()).toEqual([])
    await store.notes.create({ kind: 'note', title: 'New', body: '' })
    expect(await store.notes.getAll()).toHaveLength(1)
  })
})

describe('change notices', () => {
  it('tells other tabs only when a write changed something', async () => {
    const { store, onWrite } = setup()
    const t = await store.tasks.create({ title: 'A', dueDate: '2026-10-02' })
    onWrite.mockClear()
    await store.tasks.update('missing', { title: 'x' })
    await store.tasks.purge('missing')
    await store.filters.delete('missing')
    await store.settings.save({ ...DEFAULT_SETTINGS })
    expect(onWrite).not.toHaveBeenCalled()
    await store.tasks.purge(t.id)
    await store.tasks.purge(t.id) // already deleted
    expect(onWrite).toHaveBeenCalledOnce()
  })
})

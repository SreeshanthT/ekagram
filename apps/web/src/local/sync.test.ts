import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@ekagram/contract/constants'
import { SyncEngine } from '@ekagram/sync-client'
import { FakeNetwork, FakeServer } from '@ekagram/sync-client/testing'
import { clearLocalRecords, openLocalDatabase, recordTables, type LocalDatabase } from './db'
import { createLocalStore } from './store'
import { createIndexedDbSyncStorage } from './syncStorage'

const opened: LocalDatabase[] = []
let n = 0

/** One browser signed in to the account: its database, store and sync engine. */
function device(server: FakeServer) {
  const db = openLocalDatabase(`sync-test-${++n}`)
  opened.push(db)
  const store = createLocalStore(db, { syncing: true })
  const storage = createIndexedDbSyncStorage(db, { onRemoteChanges: () => {} })
  const engine = new SyncEngine({ storage, transport: new FakeNetwork(server) })
  return { db, store, storage, engine, sync: () => engine.syncNow() }
}

afterEach(async () => {
  for (const db of opened.splice(0)) {
    db.close()
    await db.delete()
  }
})

const task = (title: string) => ({ title, dueDate: '2026-10-02' })

describe('web sync', () => {
  it('queues every kind of change with the record, and leaves the outbox empty once pushed', async () => {
    const server = new FakeServer()
    const a = device(server)
    const t = await a.store.tasks.create(task('Write'))
    await a.store.tasks.update(t.id, { title: 'Write more' })
    const p = await a.store.projects.create({ name: 'P', color: '#000000' })
    await a.store.filters.create({ name: 'F', tags: ['x'] })
    await a.store.sessions.add({ taskId: t.id, startedAt: '2026-10-02T09:00:00.000Z', durationSeconds: 1500 })
    await a.store.settings.save({ ...DEFAULT_SETTINGS, workDurationMin: 50 })
    await a.store.projects.delete(p.id)
    const kinds = (await a.db.outbox.orderBy('seq').toArray()).map((r) => `${r.mutation.op} ${r.entity}`)
    expect(kinds).toEqual([
      'upsert task',
      'upsert task',
      'upsert project',
      'upsert savedFilter',
      'upsert focusSession',
      'upsert setting',
      'delete project'
    ])
    await a.sync()
    expect(await a.storage.outboxSize()).toBe(0)
    expect([...server.live('task').values()]).toMatchObject([{ title: 'Write more' }])
    expect(server.live('project').size).toBe(0)
  })

  it('brings two browsers to the same data, deletes included', async () => {
    const server = new FakeServer()
    const a = device(server)
    const b = device(server)
    const kept = await a.store.tasks.create(task('Kept'))
    const gone = await a.store.tasks.create(task('Gone'))
    await a.store.settings.save({ ...DEFAULT_SETTINGS, chimeSound: 'digital' })
    await a.sync()
    await b.sync()
    expect((await b.store.tasks.getAll()).map((x) => x.title).sort()).toEqual(['Gone', 'Kept'])
    expect((await b.store.settings.get()).chimeSound).toBe('digital')

    await b.store.tasks.update(kept.id, { completed: true })
    await b.store.tasks.purge(gone.id)
    await b.sync()
    await a.sync()
    expect(await a.store.tasks.getAll()).toMatchObject([{ id: kept.id, completed: true }])
    // Local writes made after pulling stay newer than the pulled copy.
    const edited = await a.store.tasks.update(kept.id, { title: 'Kept, renamed' })
    expect(Date.parse(edited!.updatedAt)).toBeGreaterThan(Date.parse((await b.store.tasks.getAll())[0].updatedAt))
  })

  it('syncs notes between browsers, edits and deletes included', async () => {
    const server = new FakeServer()
    const a = device(server)
    const b = device(server)
    const sticky = await a.store.notes.create({ kind: 'sticky', title: '', body: 'Buy milk', color: '#ffd54f' })
    await a.sync()
    await b.sync()
    expect(await b.store.notes.getAll()).toEqual([sticky])

    await b.store.notes.update(sticky.id, { body: 'Buy oat milk' })
    await b.sync()
    await a.sync()
    expect((await a.store.notes.getAll()).map((x) => x.body)).toEqual(['Buy oat milk'])

    await a.store.notes.delete(sticky.id)
    await a.sync()
    await b.sync()
    expect(await b.store.notes.getAll()).toEqual([])
  })

  it('keeps a queued newer local edit over an older pulled copy', async () => {
    const server = new FakeServer()
    const a = device(server)
    const b = device(server)
    const t = await a.store.tasks.create(task('Original'))
    await a.sync()
    await b.sync()
    await b.store.tasks.update(t.id, { title: 'From B' })
    await b.sync()
    // A edits after B (later stamp) but hasn't pushed yet; its pull must not overwrite the edit.
    await new Promise((r) => setTimeout(r, 5))
    await a.store.tasks.update(t.id, { title: 'From A' })
    const storage = a.storage
    const cursor = await storage.getCursor()
    await storage.applyChanges(server.pull(cursor, 100).changes)
    expect((await a.store.tasks.getAll())[0].title).toBe('From A')
    await a.sync()
    await b.sync()
    expect((await b.store.tasks.getAll())[0].title).toBe('From A')
  })

  it('prunes what a resync does not confirm, but keeps queued and held records', async () => {
    const server = new FakeServer()
    const a = device(server)
    const onServer = await a.store.tasks.create(task('On server'))
    await a.sync()
    // Records the server never had: one queued, one held back by a plan limit, one neither.
    const queued = await a.store.tasks.create(task('Queued'))
    const held = await a.store.tasks.create(task('Held'))
    const stray = await a.store.tasks.create(task('Stray'))
    await a.db.outbox.filter((r) => r.recordId === held.id || r.recordId === stray.id).delete()
    await a.db.held.put({ entity: 'task', recordId: held.id, heldAt: 1 })

    await a.storage.beginReset()
    await a.storage.applyChanges(server.pull('0', 100).changes, '99', { completeReset: true })
    expect((await a.store.tasks.getAll()).map((x) => x.id).sort()).toEqual([onServer.id, queued.id, held.id].sort())
    expect(stray.id).toBeDefined()
    expect(await a.db.unconfirmed.count()).toBe(0)
    expect(await a.storage.getCursor()).toBe('99')
  })

  it('adopts a browser’s local data into the account, queued for upload', async () => {
    const server = new FakeServer()
    const local = openLocalDatabase(`sync-test-${++n}`)
    opened.push(local)
    const localStore = createLocalStore(local)
    await localStore.tasks.create(task('Made signed out'))
    const deleted = await localStore.tasks.create(task('Deleted signed out'))
    await localStore.tasks.purge(deleted.id)
    await localStore.settings.save({ ...DEFAULT_SETTINGS, workDurationMin: 45 })

    const account = device(server)
    expect(await localStore.countRecords()).toEqual({ records: 1, settings: 1 })
    expect(await account.store.adopt(local)).toBe(1)
    await account.sync()
    expect([...server.live('task').values()]).toMatchObject([{ title: 'Made signed out' }])
    expect(server.live('setting').get('workDurationMin')).toMatchObject({ value: 45 })
  })

  it('empties a browser’s signed-out data once it’s in the account, notes and events included', async () => {
    const local = openLocalDatabase(`sync-test-${++n}`)
    opened.push(local)
    const localStore = createLocalStore(local)
    await localStore.tasks.create(task('A task'))
    await localStore.notes.create({ kind: 'note', title: 'A note', body: 'Body' })
    await localStore.settings.save({ ...DEFAULT_SETTINGS, workDurationMin: 45 })
    expect(await localStore.countRecords()).toEqual({ records: 2, settings: 1 })
    await clearLocalRecords(local)
    expect(await localStore.countRecords()).toEqual({ records: 0, settings: 0 })
    // Every record table, whatever is added later.
    for (const table of recordTables(local)) expect(await table.count()).toBe(0)
  })

  it('stops holding a record once it is deleted here', async () => {
    const server = new FakeServer()
    const a = device(server)
    const t = await a.store.tasks.create(task('Held'))
    await a.store.hold('task', t.id)
    await a.store.tasks.purge(t.id)
    expect(await a.db.held.count()).toBe(0)
  })

  it('adopting keeps the account’s copy when it is newer than the browser’s', async () => {
    const server = new FakeServer()
    const local = openLocalDatabase(`sync-test-${++n}`)
    opened.push(local)
    const account = device(server)
    const mine = await createLocalStore(local).tasks.create(task('Old local title'))
    // The same task already in the account, edited later.
    await account.db.tasks.put({
      ...mine,
      title: 'Newer account title',
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      deletedAt: null
    })
    expect(await account.store.adopt(local)).toBe(0)
    expect((await account.store.tasks.getAll())[0].title).toBe('Newer account title')
    expect(await account.db.outbox.count()).toBe(0)
  })

  it('queues held records again oldest first, and tells the syncing tab', async () => {
    const server = new FakeServer()
    const db = openLocalDatabase(`sync-test-${++n}`)
    opened.push(db)
    let notices = 0
    const store = createLocalStore(db, { syncing: true, onWrite: () => notices++ })
    const ids: string[] = []
    for (const title of ['Third', 'First', 'Second']) ids.push((await store.tasks.create(task(title))).id)
    await db.outbox.clear()
    let clock = 0
    for (const i of [1, 2, 0]) {
      await db.held.put({ entity: 'task', recordId: ids[i], heldAt: ++clock })
    }
    notices = 0
    expect(await store.requeueHeld({ task: 2 })).toBe(2)
    const queued = (await db.outbox.orderBy('seq').toArray()).map(
      (r) => (r.mutation as { data: { title: string } }).data.title
    )
    expect(queued).toEqual(['First', 'Second'])
    expect(notices).toBe(1)
    expect(server).toBeDefined()
  })

  it('restoring into an account applies the backup’s newer deletions', async () => {
    const server = new FakeServer()
    const account = device(server)
    const t = await account.store.tasks.create(task('Deleted in the backup'))
    await account.db.outbox.clear()
    const backupCopy = openLocalDatabase(`sync-test-${++n}`)
    opened.push(backupCopy)
    const later = new Date(Date.parse(t.updatedAt) + 1000).toISOString()
    await backupCopy.tasks.put({ ...t, updatedAt: later, deletedAt: later })
    expect(await account.store.adopt(backupCopy)).toBe(0) // a first sign-in brings live records only
    expect(await account.store.adopt(backupCopy, { deletions: true })).toBe(1)
    expect(await account.store.tasks.getAll()).toEqual([])
    expect((await account.db.outbox.toArray()).map((r) => r.mutation.op)).toEqual(['delete'])
  })
})

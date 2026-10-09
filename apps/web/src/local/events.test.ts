import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { SyncEngine } from '@ekagram/sync-client'
import { FakeNetwork, FakeServer } from '@ekagram/sync-client/testing'
import { openLocalDatabase, type LocalDatabase } from './db'
import { backupFile, readBackup, writeBackup } from './files'
import { createLocalStore } from './store'
import { createIndexedDbSyncStorage } from './syncStorage'

// Calendar events in the browser (#141): the store, sync between browsers, backups and the upgrade.

const opened: LocalDatabase[] = []
let n = 0
const open = (name = `events-test-${++n}`) => {
  const db = openLocalDatabase(name)
  opened.push(db)
  return db
}

afterEach(async () => {
  for (const db of opened.splice(0)) {
    db.close()
    await db.delete()
  }
})

const standup = {
  title: 'Standup',
  allDay: false,
  start: '2026-10-05T09:00',
  end: '2026-10-05T09:15',
  timeZone: 'Asia/Kolkata'
}

describe('events in the browser', () => {
  it('creates, edits and deletes events, a series with its overrides', async () => {
    const store = createLocalStore(open())
    const series = await store.events.create({ ...standup, rrule: 'FREQ=WEEKLY;BYDAY=MO' })
    expect(series).toMatchObject({ ...standup, notes: '', exdates: [], reminders: [], recurringEventId: null })
    const override = await store.events.create({
      ...standup,
      start: '2026-10-12T10:00',
      end: '2026-10-12T10:15',
      recurringEventId: series.id,
      originalStart: '2026-10-12T09:00'
    })
    const other = await store.events.create({
      title: 'Holiday',
      allDay: true,
      start: '2026-12-25',
      end: '2026-12-26',
      timeZone: 'UTC'
    })
    expect((await store.events.getAll()).map((e) => e.id)).toEqual([series.id, override.id, other.id])

    expect(await store.events.update(series.id, { title: 'Standup' })).toEqual(series) // no change, no write
    const edited = await store.events.update(series.id, { exdates: ['2026-10-19T09:00'] })
    expect(edited?.exdates).toEqual(['2026-10-19T09:00'])

    await store.events.delete(series.id)
    expect(await store.events.getAll()).toEqual([other])
  })

  it('keeps the same copy as the other platforms: trimmed, with occurrences and projects kept in step', async () => {
    const db = open()
    const store = createLocalStore(db)
    const project = await store.projects.create({ name: 'Work', color: '#4f46e5' })
    const series = await store.events.create({
      ...standup,
      title: '  Standup  ',
      rrule: 'FREQ=DAILY',
      projectId: project.id
    })
    expect(series.title).toBe('Standup')
    const override = await store.events.create({
      ...standup,
      start: '2026-10-06T11:00',
      end: '2026-10-06T11:15',
      recurringEventId: series.id,
      originalStart: '2026-10-06T09:00'
    })

    // Deleting an override removes that occurrence from the series.
    await store.events.delete(override.id)
    expect((await store.events.getAll())[0].exdates).toEqual(['2026-10-06T09:00'])

    // Deleting a project unlinks its events.
    await store.projects.delete(project.id)
    expect((await store.events.getAll())[0].projectId).toBeNull()

    // Deleted in this page: it comes back as it was (the occurrence leaves the exdates again).
    expect(await store.events.restore(override.id)).toMatchObject({ id: override.id })
    expect((await store.events.getAll()).find((e) => e.id === series.id)?.exdates).toEqual([])
    expect(await store.events.restore(override.id)).toBeNull()
    await store.events.delete(series.id)
    expect(await store.events.getAll()).toEqual([])
    await store.events.restore(series.id)
    expect((await store.events.getAll()).map((e) => e.id).sort()).toEqual([series.id, override.id].sort())

    // An override that arrives after its series was deleted still goes with it.
    await store.events.delete(series.id)
    await db.events.put({ ...override, id: 'late', deletedAt: null })
    await store.events.delete(series.id)
    expect(await store.events.getAll()).toEqual([])
  })

  it('refuses what the server would refuse, storing nothing', async () => {
    const store = createLocalStore(open())
    await expect(store.events.create({ ...standup, end: '2026-10-05T08:00' })).rejects.toThrow('end')
    await expect(store.events.create({ ...standup, timeZone: 'Mars/Olympus' })).rejects.toThrow('timeZone')
    await expect(store.events.create({ ...standup, rrule: 'FREQ=HOURLY' })).rejects.toThrow('rrule')
    const event = await store.events.create(standup)
    await expect(store.events.update(event.id, { allDay: true })).rejects.toThrow('start')
    expect(await store.events.getAll()).toEqual([event])
  })

  it('syncs events between browsers, wall time and zone unchanged', async () => {
    const server = new FakeServer()
    const device = () => {
      const db = open()
      const store = createLocalStore(db, { syncing: true })
      const engine = new SyncEngine({
        storage: createIndexedDbSyncStorage(db, { onRemoteChanges: () => {} }),
        transport: new FakeNetwork(server)
      })
      return { store, sync: () => engine.syncNow() }
    }
    const a = device()
    const b = device()
    const event = await a.store.events.create({ ...standup, reminders: [10] })
    await a.sync()
    await b.sync()
    expect(await b.store.events.getAll()).toEqual([event])

    await b.store.events.update(event.id, { start: '2026-10-05T09:30', end: '2026-10-05T09:45' })
    await b.sync()
    await a.sync()
    expect((await a.store.events.getAll())[0]).toMatchObject({ start: '2026-10-05T09:30', timeZone: 'Asia/Kolkata' })

    await a.store.events.delete(event.id)
    await a.sync()
    await b.sync()
    expect(await b.store.events.getAll()).toEqual([])
  })

  it('round-trips events through a backup, and refuses broken ones in a backup', async () => {
    const source = open()
    const store = createLocalStore(source)
    await store.events.create({ ...standup, rrule: 'FREQ=DAILY;COUNT=5', reminders: [0, 15] })
    const file = readBackup(JSON.stringify(await backupFile(source)))
    if (typeof file === 'string') throw new Error(file)
    const target = open()
    await writeBackup(target, file, true)
    expect(await createLocalStore(target).events.getAll()).toEqual(await store.events.getAll())

    const broken = { ...file, events: [{ ...(file.events![0] as object), timeZone: 'Mars/Olympus' }] }
    expect(readBackup(JSON.stringify(broken))).toBe('This backup is damaged.')
  })

  it('adds events to a database from before them, keeping its data', async () => {
    const name = `events-upgrade-${++n}`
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
    old.version(3).stores({ notes: 'id, deletedAt' })
    await old.table('notes').put({ id: 'n1', kind: 'note', title: 'Kept', body: '', deletedAt: null, order: 1 })
    old.close()

    const store = createLocalStore(open(name))
    expect((await store.notes.getAll()).map((x) => x.title)).toEqual(['Kept'])
    expect(await store.events.getAll()).toEqual([])
    await store.events.create(standup)
    expect(await store.events.getAll()).toHaveLength(1)
  })
})

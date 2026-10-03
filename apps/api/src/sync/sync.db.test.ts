import { randomUUID } from 'node:crypto'
import {
  SYNC_PUSH_MAX_MUTATIONS,
  type CalendarEvent,
  type Note,
  type SyncChange,
  type SyncMutation,
  type SyncMutationResult,
  type SyncPullResult,
  type Task
} from '@ekagram/contract'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { App } from '../app'
import { syncMutations, syncWatermarks, userSettings } from '../db/schema'
import { createTestApp } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { createSignedInUser, createTask } from '../test/factories'
import type { SyncEntitlements } from './push'
import { pullChanges } from './pull'
import { purgeExpiredSyncData } from './retention'

let t: TestDatabase
let app: App

beforeAll(async () => {
  t = await createTestDatabase()
  ;({ app } = await createTestApp(t))
})

afterAll(async () => {
  await app?.close()
  await t?.destroy()
})

type Headers = Record<string, string>

async function push(who: Headers, mutations: SyncMutation[], target: App = app): Promise<SyncMutationResult[]> {
  const res = await target.inject({ method: 'POST', url: '/sync/push', headers: who, payload: { mutations } })
  expect(res.statusCode, res.body).toBe(200)
  return res.json().results
}

async function pull(who: Headers, since = '0', limit?: number): Promise<SyncPullResult> {
  const query = new URLSearchParams({ since, ...(limit ? { limit: String(limit) } : {}) })
  const res = await app.inject({ method: 'GET', url: `/sync/pull?${query}`, headers: who })
  expect(res.statusCode, res.body).toBe(200)
  return res.json()
}

/** Every page from `since` to the end. */
async function pullAll(who: Headers, since = '0', limit = 1000) {
  const changes: SyncChange[] = []
  let cursor = since
  let reset = false
  for (;;) {
    const page = await pull(who, cursor, limit)
    changes.push(...page.changes)
    reset ||= page.reset
    cursor = page.cursor
    if (!page.hasMore) return { changes, cursor, reset }
  }
}

// Instants in the recent past, so the server's clock never clamps them.
const base = Date.now() - 24 * 60 * 60 * 1000
const at = (offsetMs: number) => new Date(base + offsetMs).toISOString()

function task(id: string, updatedAt: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: `Task ${id.slice(0, 6)}`,
    dueDate: '2026-01-14',
    completed: false,
    createdAt: at(0),
    completedAt: null,
    estimatedPomodoros: 1,
    completedPomodoros: 0,
    priority: false,
    subtasks: [],
    recurrence: null,
    projectId: null,
    tags: [],
    order: 0,
    updatedAt,
    ...overrides
  }
}

const upsertTask = (data: Task): SyncMutation => ({ mutationId: randomUUID(), op: 'upsert', entity: 'task', data })
const deleteTask = (id: string, updatedAt: string): SyncMutation => ({
  mutationId: randomUUID(),
  op: 'delete',
  entity: 'task',
  id,
  updatedAt
})

describe('push and pull', () => {
  it('stores pushed records and returns them in version order with a cursor', async () => {
    const { headers } = await createSignedInUser(t.db)
    const a = task(randomUUID(), at(1000), { title: 'First' })
    const b = task(randomUUID(), at(2000), { title: 'Second' })
    const results = await push(headers, [
      upsertTask(a),
      upsertTask(b),
      {
        mutationId: randomUUID(),
        op: 'upsert',
        entity: 'project',
        data: { id: 'p1', name: 'Thesis', color: '#4f46e5', createdAt: at(0), updatedAt: at(3000) }
      },
      {
        mutationId: randomUUID(),
        op: 'upsert',
        entity: 'setting',
        data: { key: 'workDurationMin', value: 50, updatedAt: at(4000) }
      }
    ])
    expect(results.map((r) => r.status)).toEqual(['applied', 'applied', 'applied', 'applied'])
    const versions = results.map((r) => BigInt(r.version!))
    expect([...versions].sort((x, y) => (x < y ? -1 : 1))).toEqual(versions)

    const page = await pull(headers)
    expect(page.reset).toBe(false)
    expect(page.hasMore).toBe(false)
    expect(page.changes.map((c) => [c.entity, c.id])).toEqual([
      ['task', a.id],
      ['task', b.id],
      ['project', 'p1'],
      ['setting', 'workDurationMin']
    ])
    expect(page.changes[0].data).toEqual(a)
    expect(page.changes[3].data).toEqual({ key: 'workDurationMin', value: 50, updatedAt: at(4000) })
    expect(page.cursor).toBe(results[3].version)

    expect((await pull(headers, page.cursor)).changes).toEqual([])
  })

  it('pages through changes without skipping or repeating any', async () => {
    const { headers } = await createSignedInUser(t.db)
    const ids = Array.from({ length: 7 }, () => randomUUID())
    await push(
      headers,
      ids.map((id, i) => upsertTask(task(id, at(i))))
    )
    const sizes: number[] = []
    const seen: string[] = []
    let cursor = '0'
    for (;;) {
      const page = await pull(headers, cursor, 3)
      sizes.push(page.changes.length)
      seen.push(...page.changes.map((c) => c.id))
      cursor = page.cursor
      if (!page.hasMore) break
    }
    expect(sizes).toEqual([3, 3, 1])
    expect(seen).toEqual(ids)
  })

  it('includes changes made through the REST resources', async () => {
    const user = await createSignedInUser(t.db)
    const made = await createTask(t.db, user.id, { title: 'From REST' })
    const { changes } = await pull(user.headers)
    expect(changes).toEqual([expect.objectContaining({ entity: 'task', id: made.id, data: made })])
  })

  it('syncs events as they are kept: wall time and zone, series, exceptions and overrides', async () => {
    const { headers } = await createSignedInUser(t.db)
    const series: CalendarEvent = {
      id: randomUUID(),
      title: 'Standup',
      notes: '',
      allDay: false,
      start: '2026-10-05T09:00',
      end: '2026-10-05T09:15',
      timeZone: 'America/New_York',
      rrule: 'FREQ=WEEKLY;BYDAY=MO,WE',
      exdates: ['2026-10-07T09:00'],
      recurringEventId: null,
      originalStart: null,
      reminders: [10],
      color: null,
      projectId: null,
      createdAt: at(0),
      updatedAt: at(1)
    }
    const override: CalendarEvent = {
      ...series,
      id: randomUUID(),
      start: '2026-10-12T11:00',
      end: '2026-10-12T11:15',
      rrule: null,
      exdates: [],
      recurringEventId: series.id,
      originalStart: '2026-10-12T09:00'
    }
    const upsert = (data: CalendarEvent): SyncMutation => ({
      mutationId: randomUUID(),
      op: 'upsert',
      entity: 'event',
      data
    })
    const results = await push(headers, [upsert(series), upsert(override)])
    expect(results.map((r) => r.status)).toEqual(['applied', 'applied'])
    const { changes } = await pull(headers)
    expect(changes.map((c) => c.data)).toEqual([series, override])

    // The rules between fields hold on sync too: a push with a broken event is refused, naming the field.
    const bad = await app.inject({
      method: 'POST',
      url: '/sync/push',
      headers,
      payload: { mutations: [upsert({ ...series, id: randomUUID(), end: '2026-10-05T08:00' })] }
    })
    expect(bad.statusCode).toBe(400)
    expect(bad.json().error.details[0].path).toBe('body.mutations.0.data.end')
  })

  it('syncs notes and sticky notes, edits and deletes included', async () => {
    const { headers } = await createSignedInUser(t.db)
    const note: Note = {
      id: randomUUID(),
      kind: 'sticky',
      title: '',
      body: 'Buy milk',
      color: '#ffd54f',
      pinned: false,
      taskId: null,
      eventId: null,
      order: 2,
      createdAt: at(0),
      updatedAt: at(1)
    }
    const upsert = (data: Note): SyncMutation => ({ mutationId: randomUUID(), op: 'upsert', entity: 'note', data })
    await push(headers, [upsert(note), upsert({ ...note, body: 'Buy oat milk', updatedAt: at(2) })])
    expect((await pull(headers)).changes).toEqual([
      expect.objectContaining({
        entity: 'note',
        id: note.id,
        deleted: false,
        data: { ...note, body: 'Buy oat milk', updatedAt: at(2) }
      })
    ])
    await push(headers, [{ mutationId: randomUUID(), op: 'delete', entity: 'note', id: note.id, updatedAt: at(3) }])
    expect((await pull(headers)).changes).toEqual([
      expect.objectContaining({ entity: 'note', id: note.id, deleted: true })
    ])
  })

  it('ends a page early when its changes reach the size budget, without skipping any', async () => {
    const user = await createSignedInUser(t.db)
    const big = (i: number): SyncMutation => ({
      mutationId: randomUUID(),
      op: 'upsert',
      entity: 'note',
      data: {
        id: `big-${i}`,
        kind: 'note',
        title: '',
        body: 'x'.repeat(40_000),
        color: null,
        pinned: false,
        taskId: null,
        eventId: null,
        order: i,
        createdAt: at(0),
        updatedAt: at(i + 1)
      }
    })
    await push(user.headers, [0, 1, 2, 3, 4].map(big))
    const seen: string[] = []
    let cursor = '0'
    let pages = 0
    for (;;) {
      // Room for two notes a page (each is a little over 40 kB as JSON).
      const page = await pullChanges(t.db, user.id, cursor, 100, 90_000)
      expect(page.changes.length).toBeLessThanOrEqual(2)
      seen.push(...page.changes.map((c) => c.id))
      cursor = page.cursor
      pages++
      if (!page.hasMore) break
    }
    expect(seen).toEqual(['big-0', 'big-1', 'big-2', 'big-3', 'big-4'])
    expect(pages).toBe(3)
    // A single change bigger than the budget still goes through, alone.
    const one = await pullChanges(t.db, user.id, '0', 100, 10)
    expect(one.changes.map((c) => c.id)).toEqual(['big-0'])
    expect(one.hasMore).toBe(true)
  })

  it("keeps each account's records apart, even with the same ids", async () => {
    const alice = await createSignedInUser(t.db)
    const bob = await createSignedInUser(t.db)
    await push(alice.headers, [upsertTask(task('shared-id', at(1), { title: 'Alice' }))])
    await push(bob.headers, [upsertTask(task('shared-id', at(1), { title: 'Bob' }))])
    expect((await pull(alice.headers)).changes.map((c) => (c.data as Task).title)).toEqual(['Alice'])
    expect((await pull(bob.headers)).changes.map((c) => (c.data as Task).title)).toEqual(['Bob'])
    await push(bob.headers, [deleteTask('shared-id', at(2))])
    expect((await pull(alice.headers)).changes[0].deleted).toBe(false)
  })
})

describe('last write wins', () => {
  it('keeps the newest edit, whichever arrives last', async () => {
    const { headers } = await createSignedInUser(t.db)
    const id = randomUUID()
    const [newer] = await push(headers, [upsertTask(task(id, at(2000), { title: 'Newer' }))])
    const [older] = await push(headers, [upsertTask(task(id, at(1000), { title: 'Older' }))])
    const [same] = await push(headers, [upsertTask(task(id, at(2000), { title: 'Same time' }))])
    expect([newer.status, older.status, same.status]).toEqual(['applied', 'stale', 'stale'])
    expect(older.version).toBeNull()
    const { changes } = await pull(headers)
    expect(changes).toHaveLength(1)
    expect((changes[0].data as Task).title).toBe('Newer')
    expect(changes[0].version).toBe(newer.version)
  })

  it("returns the server's record with a stale result, which a later pull wouldn't bring", async () => {
    const { headers } = await createSignedInUser(t.db)
    const id = randomUUID()
    await push(headers, [upsertTask(task(id, at(2000), { title: 'Newer' }))])
    const { cursor } = await pull(headers)
    // This device has already pulled past the newer edit, then pushes an older one of its own.
    const [result] = await push(headers, [upsertTask(task(id, at(1000), { title: 'Older' }))])
    expect(result.status).toBe('stale')
    expect(result.current).toMatchObject({ entity: 'task', id, deleted: false, data: { title: 'Newer' } })
    expect((await pull(headers, cursor)).changes).toEqual([])

    const [missing] = await push(headers, [deleteTask('never-synced', at(1))])
    expect(missing.current).toBeNull()
  })

  it('tombstones deletes, which lose to later edits and win over earlier ones', async () => {
    const { headers } = await createSignedInUser(t.db)
    const id = randomUUID()
    await push(headers, [upsertTask(task(id, at(1000)))])
    const [deleted] = await push(headers, [deleteTask(id, at(2000))])
    expect(deleted.status).toBe('applied')
    expect((await pull(headers)).changes).toEqual([
      { entity: 'task', id, version: deleted.version, updatedAt: at(2000), deleted: true, data: null }
    ])

    const [earlierEdit] = await push(headers, [upsertTask(task(id, at(1500), { title: 'Edited offline' }))])
    expect(earlierEdit.status).toBe('stale')

    const [laterEdit] = await push(headers, [upsertTask(task(id, at(3000), { title: 'Restored' }))])
    expect(laterEdit.status).toBe('applied')
    const [change] = (await pull(headers)).changes
    expect(change).toMatchObject({ deleted: false, data: { title: 'Restored' } })
  })

  it('reports deleting a record the server never had as stale', async () => {
    const { headers } = await createSignedInUser(t.db)
    const [result] = await push(headers, [deleteTask('never-synced', at(1))])
    expect(result).toMatchObject({ status: 'stale', version: null })
  })

  it("doesn't let a clock running ahead win forever", async () => {
    const { headers } = await createSignedInUser(t.db)
    const id = randomUUID()
    const future = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString()
    await push(headers, [upsertTask(task(id, future, { title: 'From the future' }))])
    const stored = (await pull(headers)).changes[0].data as Task
    expect(Date.parse(stored.updatedAt)).toBeLessThanOrEqual(Date.now())

    const [fix] = await push(headers, [upsertTask(task(id, new Date().toISOString(), { title: 'Now' }))])
    expect(fix.status).toBe('applied')
  })

  it('merges settings per key', async () => {
    const { headers } = await createSignedInUser(t.db)
    const setting = (key: 'workDurationMin' | 'chimeSound', value: unknown, ms: number): SyncMutation =>
      ({
        mutationId: randomUUID(),
        op: 'upsert',
        entity: 'setting',
        data: { key, value, updatedAt: at(ms) }
      }) as SyncMutation
    const results = await push(headers, [
      setting('workDurationMin', 40, 2000),
      setting('chimeSound', 'digital', 1000),
      setting('workDurationMin', 30, 1000)
    ])
    expect(results.map((r) => r.status)).toEqual(['applied', 'applied', 'stale'])
    const res = await app.inject({ method: 'GET', url: '/settings', headers })
    expect(res.json()).toMatchObject({ workDurationMin: 40, chimeSound: 'digital' })
  })

  it('skips setting keys this server does not know, but moves past them', async () => {
    const user = await createSignedInUser(t.db)
    await t.db
      .insert(userSettings)
      .values({ userId: user.id, key: 'fromANewerClient', value: 1, updatedAt: new Date() })
    const page = await pull(user.headers)
    expect(page.changes).toEqual([])
    expect(page.cursor).not.toBe('0')
  })
})

describe('idempotency', () => {
  it('returns the same results when a push is retried, without applying it again', async () => {
    const { headers } = await createSignedInUser(t.db)
    const id = randomUUID()
    const batch = [upsertTask(task(id, at(1000))), deleteTask('missing', at(1)), upsertTask(task(id, at(500)))]
    const first = await push(headers, batch)
    const cursor = (await pull(headers)).cursor
    const again = await push(headers, batch)
    expect(again).toEqual(first)
    expect((await pull(headers, cursor)).changes).toEqual([])
  })

  it('treats a repeated mutation id within one batch as the same mutation', async () => {
    const { headers } = await createSignedInUser(t.db)
    const m = upsertTask(task(randomUUID(), at(1)))
    const [a, b] = await push(headers, [m, m])
    expect(b).toEqual(a)
    expect(a.status).toBe('applied')
  })

  it('handles the same push arriving twice at once', async () => {
    const { headers } = await createSignedInUser(t.db)
    const batch = Array.from({ length: 20 }, (_, i) => upsertTask(task(randomUUID(), at(i))))
    const [one, two] = await Promise.all([push(headers, batch), push(headers, batch)])
    expect(two).toEqual(one)
    expect(one.every((r) => r.status === 'applied')).toBe(true)
  })
})

describe('validation and limits', () => {
  it('rejects malformed mutations with the index of the bad one', async () => {
    const { headers } = await createSignedInUser(t.db)
    const bad = { ...upsertTask(task(randomUUID(), at(1))), data: { ...task('x', 'yesterday') } }
    const res = await app.inject({
      method: 'POST',
      url: '/sync/push',
      headers,
      payload: { mutations: [upsertTask(task(randomUUID(), at(1))), bad] }
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.details.some((d: { segments: unknown[] }) => d.segments[2] === 1)).toBe(true)
  })

  it(`accepts at most ${SYNC_PUSH_MAX_MUTATIONS} mutations per push`, async () => {
    const { headers } = await createSignedInUser(t.db)
    const mutations = Array.from({ length: SYNC_PUSH_MAX_MUTATIONS + 1 }, () => deleteTask(randomUUID(), at(1)))
    const res = await app.inject({ method: 'POST', url: '/sync/push', headers, payload: { mutations } })
    expect(res.statusCode).toBe(400)
  })

  it('rejects settings values the contract rejects, and unknown cursors', async () => {
    const { headers } = await createSignedInUser(t.db)
    const res = await app.inject({
      method: 'POST',
      url: '/sync/push',
      headers,
      payload: {
        mutations: [
          {
            mutationId: 'm',
            op: 'upsert',
            entity: 'setting',
            data: { key: 'workDurationMin', value: 999, updatedAt: at(1) }
          }
        ]
      }
    })
    expect(res.statusCode).toBe(400)
    for (const since of ['abc', '9223372036854775808', 'r', '-1']) {
      expect((await app.inject({ method: 'GET', url: `/sync/pull?since=${since}`, headers })).statusCode, since).toBe(
        400
      )
    }
  })

  it('asks the plan limits before creating records, never before edits or deletes', async () => {
    const asked: string[] = []
    const entitlements: SyncEntitlements = {
      canCreate: async (_tx, _userId, entity) => {
        asked.push(entity)
        return false
      }
    }
    const limited = await createTestApp(t, { syncEntitlements: entitlements })
    try {
      const user = await createSignedInUser(t.db)
      const existing = await createTask(t.db, user.id, { updatedAt: at(1) })
      const results = await push(
        user.headers,
        [
          upsertTask(task(randomUUID(), at(1))),
          upsertTask({ ...existing, title: 'Edited', updatedAt: at(2) }),
          deleteTask(existing.id, at(3))
        ],
        limited.app
      )
      expect(results.map((r) => [r.status, r.reason])).toEqual([
        ['rejected', 'limit_reached'],
        ['applied', undefined],
        ['applied', undefined]
      ])
      expect(asked).toEqual(['task'])

      // Bringing a deleted record back counts as creating one.
      const revived = await push(
        user.headers,
        [upsertTask({ ...existing, title: 'Back', updatedAt: at(4) })],
        limited.app
      )
      expect(revived[0]).toMatchObject({ status: 'rejected', reason: 'limit_reached' })
      expect(asked).toEqual(['task', 'task'])
    } finally {
      await limited.app.close()
    }
  })
})

describe('retention', () => {
  it('purges old tombstones and tells devices with an older cursor to resync', async () => {
    const user = await createSignedInUser(t.db)
    const keep = task(randomUUID(), at(1))
    const gone = randomUUID()
    await push(user.headers, [upsertTask(keep), upsertTask(task(gone, at(2)))])
    const oldCursor = (await pull(user.headers)).cursor
    await push(user.headers, [deleteTask(gone, at(3))])
    const afterDelete = (await pull(user.headers)).cursor

    // Well past the retention window for everything written so far.
    const result = await purgeExpiredSyncData(t.db, { now: new Date(Date.now() + 40 * 24 * 60 * 60 * 1000) })
    expect(result!.tombstones).toBeGreaterThanOrEqual(1)
    const [mark] = await t.db.select().from(syncWatermarks).where(eq(syncWatermarks.userId, user.id))
    expect(mark.purgedVersion.toString()).toBe(afterDelete)
    expect(await t.db.select().from(syncMutations).where(eq(syncMutations.userId, user.id))).toEqual([])

    // A device that last synced before the delete can't learn about it any more: start over.
    const stale = await pullAll(user.headers, oldCursor)
    expect(stale.reset).toBe(true)
    expect(stale.changes.map((c) => c.id)).toEqual([keep.id])

    // A device that saw the delete carries on normally.
    const current = await pull(user.headers, afterDelete)
    expect(current).toMatchObject({ reset: false, changes: [] })
  })

  it('finishes a multi-page resync and then continues normally, even when the newest write was purged', async () => {
    const user = await createSignedInUser(t.db)
    const ids = Array.from({ length: 5 }, () => randomUUID())
    await push(
      user.headers,
      ids.map((id, i) => upsertTask(task(id, at(i + 1))))
    )
    const oldCursor = (await pull(user.headers)).cursor
    const doomed = randomUUID()
    await push(user.headers, [upsertTask(task(doomed, at(10))), deleteTask(doomed, at(11))])
    await purgeExpiredSyncData(t.db, { now: new Date(Date.now() + 40 * 24 * 60 * 60 * 1000) })

    const pages: SyncPullResult[] = []
    let cursor = oldCursor
    for (let i = 0; i < 10; i++) {
      const page = await pull(user.headers, cursor, 2)
      pages.push(page)
      cursor = page.cursor
      if (!page.hasMore) break
    }
    expect(pages.map((p) => p.changes.length)).toEqual([2, 2, 1])
    expect(pages.every((p) => p.reset)).toBe(true)
    expect(pages.flatMap((p) => p.changes.map((c) => c.id))).toEqual(ids)

    const [mark] = await t.db.select().from(syncWatermarks).where(eq(syncWatermarks.userId, user.id))
    expect(BigInt(cursor)).toBeGreaterThanOrEqual(mark.purgedVersion)
    expect(await pull(user.headers, cursor)).toMatchObject({ reset: false, changes: [], hasMore: false })
  })

  it('keeps a tombstone for the full window when the delete was made offline long ago', async () => {
    const user = await createSignedInUser(t.db)
    const id = randomUUID()
    const monthsAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()
    await push(user.headers, [upsertTask(task(id, monthsAgo))])
    // Deleted offline three months ago, pushed just now.
    await push(user.headers, [deleteTask(id, new Date(Date.parse(monthsAgo) + 1000).toISOString())])
    await purgeExpiredSyncData(t.db)
    const { changes } = await pull(user.headers)
    expect(changes).toEqual([expect.objectContaining({ id, deleted: true })])
  })

  it('runs on one instance at a time', async () => {
    const results = await Promise.all([purgeExpiredSyncData(t.db), purgeExpiredSyncData(t.db)])
    expect(results.filter((r) => r === null).length).toBeLessThanOrEqual(1)
  })
})

// --- convergence ---------------------------------------------------------------------------------

/** A deterministic PRNG, so a failing run can be replayed from its seed. */
function mulberry32(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let r = Math.imul(a ^ (a >>> 15), 1 | a)
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}

type State = Map<string, { deleted: boolean; title: string | null; updatedAt: number }>

/** A client in miniature: local records, an outbox, and a pull cursor. */
class Device {
  local: State = new Map()
  outbox: SyncMutation[] = []
  cursor = '0'
  constructor(readonly headers: Headers) {}

  write(mutation: SyncMutation, record: { deleted: boolean; title: string | null; updatedAt: number }, id: string) {
    this.local.set(id, record)
    this.outbox.push(mutation)
  }

  async push() {
    const batch = this.outbox.splice(0)
    if (batch.length === 0) return
    for (const result of await push(this.headers, batch)) {
      if (result.status === 'stale' && result.current) this.apply(result.current)
    }
  }

  apply(c: SyncChange) {
    if (c.entity !== 'task') return
    this.local.set(c.id, {
      deleted: c.deleted,
      title: c.deleted ? null : (c.data as Task).title,
      updatedAt: c.deleted ? -1 : Date.parse((c.data as Task).updatedAt) - base
    })
  }

  async pull() {
    const { changes, cursor } = await pullAll(this.headers, this.cursor, 7)
    for (const c of changes) this.apply(c)
    this.cursor = cursor
  }
}

describe('convergence', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    it(`two devices editing the same records converge on the newest write (seed ${seed})`, async () => {
      const random = mulberry32(seed)
      const { headers } = await createSignedInUser(t.db)
      const devices = [new Device(headers), new Device(headers)]
      const ids = Array.from({ length: 6 }, () => randomUUID())
      // The reference: for each record, the write with the newest timestamp.
      const model: State = new Map()
      const used = new Set<number>()
      const uniqueTime = () => {
        let ms: number
        do ms = 1 + Math.floor(random() * 3_600_000)
        while (used.has(ms))
        used.add(ms)
        return ms
      }

      for (let step = 0; step < 80; step++) {
        const device = devices[Math.floor(random() * 2)]
        const roll = random()
        if (roll < 0.55) {
          const id = ids[Math.floor(random() * ids.length)]
          const ms = uniqueTime()
          // Like a real client, a device only deletes records it has (created, or pulled). So the
          // server has the record by the time the delete arrives, and a delete is just another write.
          const canDelete = device.local.get(id)?.deleted === false
          const record =
            canDelete && random() < 0.3
              ? { deleted: true, title: null, updatedAt: ms }
              : { deleted: false, title: `v${step}`, updatedAt: ms }
          device.write(
            record.deleted ? deleteTask(id, at(ms)) : upsertTask(task(id, at(ms), { title: record.title! })),
            record,
            id
          )
          // Last write wins: whatever order the writes reach the server in, the newest one stays.
          const current = model.get(id)
          if (!current || current.updatedAt < ms) model.set(id, record)
        } else if (roll < 0.75) {
          await device.push()
        } else if (roll < 0.9) {
          await device.pull()
        } else {
          // Both devices at once: the server serializes each user's pushes.
          await Promise.all(devices.map((d) => d.push()))
        }
      }

      // Everyone syncs until the outboxes are empty and nothing new arrives.
      for (const d of devices) await d.push()
      for (const d of devices) await d.pull()

      const server = new Map<string, { deleted: boolean; title: string | null }>()
      for (const c of (await pullAll(headers)).changes) {
        if (c.entity === 'task')
          server.set(c.id, { deleted: c.deleted, title: c.deleted ? null : (c.data as Task).title })
      }
      const view = (state: State) =>
        new Map([...state].map(([id, r]) => [id, { deleted: r.deleted, title: r.deleted ? null : r.title }]))
      // Records only ever deleted locally (never on the server) don't exist anywhere else.
      const known = (state: State) => new Map([...view(state)].filter(([id]) => server.has(id)))

      expect(server).toEqual(view(model))
      for (const d of devices) expect(known(d.local)).toEqual(server)
    })
  }
})

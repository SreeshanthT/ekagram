import type { SyncMutation, Task } from '@ekagram/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SyncEngine, type DroppedMutation, type SyncEngineOptions, type SyncStatus } from './engine'
import { MemoryStorage } from './memory-storage'
import { mutationRecordId } from './storage'
import { FakeNetwork, FakeOnline, FakeServer } from './testing/fake-server'

const base = Date.parse('2026-03-01T09:00:00.000Z')
const at = (offsetMs: number) => new Date(base + offsetMs).toISOString()
let counter = 0

function task(id: string, updatedAt: string, title = `Task ${id}`): Task {
  return {
    id,
    title,
    dueDate: '2026-03-01',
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
    updatedAt
  }
}

const upsert = (id: string, ms: number, title?: string): SyncMutation => ({
  mutationId: `m${++counter}`,
  op: 'upsert',
  entity: 'task',
  data: task(id, at(ms), title)
})
const remove = (id: string, ms: number): SyncMutation => ({
  mutationId: `m${++counter}`,
  op: 'delete',
  entity: 'task',
  id,
  updatedAt: at(ms)
})

const titles = (records: Map<string, unknown>) =>
  Object.fromEntries([...records].map(([id, data]) => [id, (data as Task).title]))

function setup(options: Partial<SyncEngineOptions> & { server?: FakeServer; maxMutations?: number } = {}) {
  const server = options.server ?? new FakeServer()
  const network = new FakeNetwork(server, options.maxMutations)
  const storage = (options.storage as MemoryStorage | undefined) ?? new MemoryStorage()
  const engine = new SyncEngine({ transport: network, random: () => 1, ...options, storage })
  const statuses: SyncStatus[] = []
  const dropped: DroppedMutation[] = []
  engine.onStatus((s) => statuses.push(s))
  engine.onDropped((d) => dropped.push(d))
  return { server, network, storage, engine, statuses, dropped }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('pushing and pulling', () => {
  it('pushes local changes, pulls everyone else’s, and reports idle', async () => {
    const { server, storage, engine } = setup()
    server.writeDirect(upsert('remote', 5, 'From another device'))
    storage.write(upsert('local', 10, 'Made here'))

    await engine.syncNow()

    expect(titles(server.live('task'))).toEqual({ remote: 'From another device', local: 'Made here' })
    expect(titles(storage.live('task'))).toEqual({ remote: 'From another device', local: 'Made here' })
    expect(storage.outbox).toEqual([])
    expect(engine.getStatus()).toMatchObject({ state: 'idle', pending: 0, error: null })
    expect(storage.cursor).toBe('2')
  })

  it('pages through large pulls', async () => {
    const { server, storage, engine, network } = setup({ pullLimit: 2 })
    for (let i = 0; i < 5; i++) server.writeDirect(upsert(`t${i}`, i + 1))
    await engine.syncNow()
    expect(storage.live('task').size).toBe(5)
    expect(network.requests.filter((r) => r.endpoint === 'pull')).toHaveLength(3)
  })

  it("keeps a local edit that hasn't been pushed over an older one pulled from the server", async () => {
    const { server, storage, engine, network } = setup()
    server.writeDirect(upsert('x', 10, 'Server, older'))
    storage.write(upsert('x', 20, 'Local, newer'))
    network.failNext({ kind: 'status', status: 503 })
    await engine.syncNow() // the push fails; nothing is pulled yet
    expect(titles(storage.live('task'))).toEqual({ x: 'Local, newer' })

    await engine.syncNow()
    expect(titles(server.live('task'))).toEqual({ x: 'Local, newer' })
    expect(titles(storage.live('task'))).toEqual({ x: 'Local, newer' })
  })

  it("adopts the server's record when a push turns out stale, even past the cursor", async () => {
    const { server, storage, engine } = setup()
    server.writeDirect(upsert('x', 20, 'Newer elsewhere'))
    await engine.syncNow()
    storage.write(upsert('x', 10, 'Older edit made offline'))
    await engine.syncNow()
    expect(titles(storage.live('task'))).toEqual({ x: 'Newer elsewhere' })
    expect(storage.outbox).toEqual([])
  })

  it('batches pushes by count and by size', async () => {
    const { storage, engine, network } = setup({ maxBatch: { mutations: 3, bytes: 1700 } })
    for (let i = 0; i < 8; i++) storage.write(upsert(`t${i}`, i + 1, 'x'.repeat(400)))
    await engine.syncNow()
    const pushes = network.requests.filter((r) => r.endpoint === 'push').map((r) => r.size)
    expect(pushes.every((n) => n <= 3)).toBe(true)
    expect(pushes.reduce((a, b) => a + b, 0)).toBe(8)
    expect(pushes.length).toBeGreaterThan(3) // the byte limit split some batches further
  })
})

describe('network trouble', () => {
  it('syncs offline edits once the network is back', async () => {
    const online = new FakeOnline(false)
    const { server, storage, engine } = setup({ online })
    engine.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(engine.getStatus().state).toBe('offline')

    storage.write(upsert('a', 1))
    storage.write(upsert('b', 2))
    engine.notifyChange()
    await vi.advanceTimersByTimeAsync(5000)
    expect(server.live('task').size).toBe(0)
    expect(engine.getStatus()).toMatchObject({ state: 'offline', pending: 2 })

    online.set(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(server.live('task').size).toBe(2)
    expect(engine.getStatus()).toMatchObject({ state: 'idle', pending: 0 })
    engine.stop()
  })

  it('applies a push exactly once when its response is lost, and creates no duplicates', async () => {
    const { server, storage, engine, network } = setup()
    storage.write(upsert('a', 1))
    storage.write(remove('a', 2))
    storage.write(upsert('b', 3))
    network.failNext({ kind: 'lost-response' })

    await engine.syncNow()
    expect(engine.getStatus().state).toBe('error')
    expect(storage.outbox).toHaveLength(3) // not acknowledged, so still queued

    await engine.syncNow()
    expect(server.applied).toHaveLength(3)
    expect(titles(server.live('task'))).toEqual({ b: 'Task b' })
    expect(titles(storage.live('task'))).toEqual({ b: 'Task b' })
    expect(storage.outbox).toEqual([])
  })

  it('recovers after the app restarts mid-sync', async () => {
    const storage = new MemoryStorage()
    const first = setup({ storage, pullLimit: 1 })
    first.server.writeDirect(upsert('r1', 1))
    first.server.writeDirect(upsert('r2', 2))
    storage.write(upsert('local', 3))
    // The push lands but its answer is lost, and the app quits before trying again.
    first.network.failNext({ kind: 'lost-response' })
    await first.engine.syncNow()

    const second = setup({ storage, server: first.server, pullLimit: 1 })
    await second.engine.syncNow()

    expect(first.server.applied.map(mutationRecordId)).toEqual(['r1', 'r2', 'local'])
    expect([...storage.live('task').keys()].sort()).toEqual(['local', 'r1', 'r2'])
    expect(storage.outbox).toEqual([])
  })

  it('backs off exponentially, honours Retry-After, and resets after a success', async () => {
    const { engine, network, statuses } = setup({ backoff: { initialMs: 1000, maxMs: 60_000 } })
    network.failNext(
      { kind: 'status', status: 503 },
      { kind: 'status', status: 503 },
      { kind: 'status', status: 429, retryAfterMs: 30_000 }
    )
    engine.start()
    await vi.advanceTimersByTimeAsync(0)
    const retryDelays = () =>
      statuses.filter((s) => s.state === 'error').map((s) => Date.parse(s.retryAt!) - Date.now())
    expect(retryDelays()).toEqual([1000])

    await vi.advanceTimersByTimeAsync(1000)
    expect(retryDelays().at(-1)).toBe(2000)
    await vi.advanceTimersByTimeAsync(2000)
    expect(retryDelays().at(-1)).toBe(30_000) // Retry-After beats the 4 s backoff
    await vi.advanceTimersByTimeAsync(29_999)
    expect(engine.getStatus().state).toBe('error')
    await vi.advanceTimersByTimeAsync(1)
    expect(engine.getStatus()).toMatchObject({ state: 'idle', error: null, retryAt: null })
    engine.stop()
  })

  it('stops on an expired session until asked again', async () => {
    const { storage, engine, network, server } = setup()
    storage.write(upsert('a', 1))
    network.failNext({ kind: 'status', status: 401 })
    engine.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(engine.getStatus()).toMatchObject({ state: 'unauthorized', pending: 1 })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(network.requests).toHaveLength(1)

    await engine.syncNow() // e.g. after signing in again
    expect(server.live('task').size).toBe(1)
    expect(engine.getStatus().state).toBe('idle')
    engine.stop()
  })
})

describe('mutations the server won’t take', () => {
  it('halves the batch on 413 and drops a single mutation that is still too large', async () => {
    const { storage, engine, server, dropped } = setup({ maxMutations: 2 })
    for (let i = 0; i < 5; i++) storage.write(upsert(`t${i}`, i + 1))
    await engine.syncNow()
    expect(server.live('task').size).toBe(5)

    const tiny = setup({ maxMutations: 0 })
    tiny.storage.write(upsert('huge', 1))
    await tiny.engine.syncNow()
    expect(tiny.dropped.map((d) => d.reason)).toEqual(['too_large'])
    expect(tiny.storage.outbox).toEqual([])
    expect(dropped).toEqual([])
  })

  it('drops only the mutations a validation error points at', async () => {
    const { storage, engine, network, server, dropped } = setup()
    storage.write(upsert('ok1', 1))
    const bad = upsert('bad', 2)
    storage.write(bad)
    storage.write(upsert('ok2', 3))
    network.failNext({
      kind: 'status',
      status: 400,
      body: {
        error: {
          code: 'validation_failed',
          message: 'Request validation failed',
          details: [{ path: 'body.mutations[1].data.title', segments: ['body', 'mutations', 1, 'data', 'title'] }]
        }
      }
    })
    await engine.syncNow()
    expect(dropped).toEqual([{ mutation: bad, reason: 'invalid' }])
    expect([...server.live('task').keys()].sort()).toEqual(['ok1', 'ok2'])
  })

  it('reports mutations rejected by plan limits and removes them from the outbox', async () => {
    const { storage, engine, network, dropped } = setup()
    const m = upsert('over-limit', 1)
    storage.write(m)
    vi.spyOn(network, 'push').mockResolvedValueOnce({
      ok: true,
      data: { results: [{ mutationId: m.mutationId, status: 'rejected', version: null, reason: 'limit_reached' }] }
    })
    await engine.syncNow()
    expect(dropped).toEqual([{ mutation: m, reason: 'limit_reached' }])
    expect(storage.outbox).toEqual([])
  })
})

describe('resync', () => {
  it('drops records deleted elsewhere after a reset, keeping local ones not yet pushed', async () => {
    const { server, storage, engine } = setup()
    server.writeDirect(upsert('kept', 1))
    server.writeDirect(upsert('gone', 2))
    await engine.syncNow()
    server.writeDirect(remove('gone', 3))
    server.writeDirect(upsert('new', 4))
    server.purgeTombstones()

    // Made offline while the deletion's tombstone was purged; still waiting to be pushed.
    storage.write(upsert('draft', 5))
    await engine.syncNow()

    expect([...storage.live('task').keys()].sort()).toEqual(['draft', 'kept', 'new'])
    expect([...storage.records.keys()]).not.toContain('task:gone')
  })

  it('finishes a resync interrupted by a restart without dropping what it already received', async () => {
    const storage = new MemoryStorage()
    const first = setup({ storage, pullLimit: 1 })
    for (let i = 0; i < 3; i++) first.server.writeDirect(upsert(`t${i}`, i + 1))
    first.server.writeDirect(upsert('doomed', 10))
    await first.engine.syncNow()
    first.server.writeDirect(remove('doomed', 11))
    first.server.purgeTombstones()

    // Pull one reset page, then fail the next one (the app quits).
    const realPull = first.network.pull.bind(first.network)
    let calls = 0
    vi.spyOn(first.network, 'pull').mockImplementation(async (since, limit) => {
      if (++calls === 2) return { ok: false, kind: 'network' }
      return realPull(since, limit)
    })
    await first.engine.syncNow()
    expect(storage.cursor.startsWith('r')).toBe(true)

    const second = setup({ storage, server: first.server, pullLimit: 1 })
    await second.engine.syncNow()
    expect([...storage.live('task').keys()].sort()).toEqual(['t0', 't1', 't2'])
    expect(storage.cursor.startsWith('r')).toBe(false)
  })
})

describe('scheduling', () => {
  it('debounces bursts of local changes into one push', async () => {
    const { storage, engine, network } = setup({ debounceMs: 1000, pollIntervalMs: 600_000 })
    engine.start()
    await vi.advanceTimersByTimeAsync(0)
    for (let i = 0; i < 5; i++) {
      storage.write(upsert(`t${i}`, i + 1))
      engine.notifyChange()
      await vi.advanceTimersByTimeAsync(200)
    }
    await vi.advanceTimersByTimeAsync(1000)
    expect(network.requests.filter((r) => r.endpoint === 'push').map((r) => r.size)).toEqual([5])
    engine.stop()
  })

  it('ends as stopped when stopped during an attempt', async () => {
    const { engine, network } = setup()
    let release!: () => void
    const realPull = network.pull.bind(network)
    vi.spyOn(network, 'pull').mockImplementationOnce(async (since, limit) => {
      await new Promise<void>((resolve) => (release = resolve))
      return realPull(since, limit)
    })
    engine.start()
    await vi.advanceTimersByTimeAsync(0)
    engine.stop()
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(engine.getStatus().state).toBe('stopped')
  })

  it('polls while idle and stops polling when stopped', async () => {
    const { engine, network } = setup({ pollIntervalMs: 10_000 })
    engine.start()
    await vi.advanceTimersByTimeAsync(30_000)
    const pulls = network.requests.filter((r) => r.endpoint === 'pull').length
    expect(pulls).toBe(4)
    engine.stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(network.requests.filter((r) => r.endpoint === 'pull').length).toBe(pulls)
    expect(engine.getStatus().state).toBe('stopped')
  })
})

describe('convergence', () => {
  function mulberry32(seed: number) {
    let a = seed
    return () => {
      a = (a + 0x6d2b79f5) | 0
      let r = Math.imul(a ^ (a >>> 15), 1 | a)
      r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296
    }
  }

  for (const seed of [11, 12, 13, 14, 15, 16]) {
    it(`two devices on a flaky network end up identical to the server (seed ${seed})`, async () => {
      vi.useRealTimers()
      const random = mulberry32(seed)
      const server = new FakeServer()
      const devices = [setup({ server, pullLimit: 3 }), setup({ server, pullLimit: 3 })]
      const ids = ['a', 'b', 'c', 'd', 'e']
      const used = new Set<number>()

      for (let step = 0; step < 120; step++) {
        const d = devices[Math.floor(random() * 2)]
        const roll = random()
        if (roll < 0.5) {
          const id = ids[Math.floor(random() * ids.length)]
          let ms: number
          do ms = 1 + Math.floor(random() * 100_000)
          while (used.has(ms))
          used.add(ms)
          const known = d.storage.live('task').has(id)
          d.storage.write(known && random() < 0.3 ? remove(id, ms) : upsert(id, ms, `v${step}`))
        } else {
          // A lost response (the server did the work) or an outage. (413s and invalid mutations drop
          // the mutation by design, so the device would rightly differ; they're tested on their own.)
          if (random() < 0.3) {
            d.network.failNext(random() < 0.5 ? { kind: 'lost-response' } : { kind: 'status', status: 503 })
          }
          await d.engine.syncNow()
        }
      }
      for (let i = 0; i < 3; i++) for (const d of devices) await d.engine.syncNow()

      const expected = titles(server.live('task'))
      for (const d of devices) {
        expect(d.storage.outbox).toEqual([])
        expect(titles(d.storage.live('task'))).toEqual(expected)
      }
    })
  }
})

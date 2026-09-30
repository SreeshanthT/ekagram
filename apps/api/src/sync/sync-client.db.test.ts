import { createApiClient } from '@ekagram/api-client'
import type { SyncMutation, Task } from '@ekagram/contract'
import { MemoryStorage, SyncEngine, createHttpTransport, type OnlineMonitor } from '@ekagram/sync-client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { App } from '../app'
import { createTestApp } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { createSignedInUser } from '../test/factories'

// End to end: the real sync engine and HTTP transport (@ekagram/sync-client) against the real API
// and Postgres. Requests go through app.inject instead of a socket, and can lose their response
// after the server has done the work.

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

class Device {
  readonly storage = new MemoryStorage()
  online = true
  /** The next request reaches the server, but its answer is lost. */
  loseNextResponse = false
  readonly engine: SyncEngine

  constructor(token: string) {
    const fetch = async (request: Request) => {
      if (!this.online) throw new TypeError('fetch failed')
      const url = new URL(request.url)
      const res = await app.inject({
        method: request.method as 'GET' | 'POST',
        url: url.pathname + url.search,
        headers: Object.fromEntries(request.headers),
        payload: request.method === 'GET' ? undefined : await request.text()
      })
      if (this.loseNextResponse) {
        this.loseNextResponse = false
        throw new TypeError('connection reset')
      }
      return new Response(res.body, { status: res.statusCode, headers: res.headers as Record<string, string> })
    }
    const api = createApiClient({ baseUrl: 'http://api.test', token, fetch })
    const monitor: OnlineMonitor = { isOnline: () => this.online, subscribe: () => () => {} }
    this.engine = new SyncEngine({
      storage: this.storage,
      transport: createHttpTransport(api),
      online: monitor,
      pullLimit: 4
    })
  }
}

const base = Date.now() - 24 * 60 * 60 * 1000
const at = (ms: number) => new Date(base + ms).toISOString()
let n = 0
const upsert = (id: string, ms: number, title: string): SyncMutation => ({
  mutationId: `it-${++n}-${Math.random()}`,
  op: 'upsert',
  entity: 'task',
  data: {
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
    updatedAt: at(ms)
  }
})
const remove = (id: string, ms: number): SyncMutation => ({
  mutationId: `it-${++n}-${Math.random()}`,
  op: 'delete',
  entity: 'task',
  id,
  updatedAt: at(ms)
})
const titles = (records: Map<string, unknown>) =>
  Object.fromEntries([...records].map(([id, data]) => [id, (data as Task).title]).sort())

describe('sync-client against the API', () => {
  it('syncs offline edits between two devices once they are back online', async () => {
    const user = await createSignedInUser(t.db)
    const laptop = new Device(user.token)
    const phone = new Device(user.token)

    laptop.online = false
    laptop.storage.write(upsert('trip', 10, 'Plan the trip'))
    await laptop.engine.syncNow()
    expect(laptop.engine.getStatus()).toMatchObject({ state: 'offline', pending: 1 })

    laptop.online = true
    await laptop.engine.syncNow()
    await phone.engine.syncNow()
    expect(titles(phone.storage.live('task'))).toEqual({ trip: 'Plan the trip' })

    phone.storage.write(upsert('trip', 20, 'Plan the trip (booked)'))
    await phone.engine.syncNow()
    await laptop.engine.syncNow()
    expect(titles(laptop.storage.live('task'))).toEqual({ trip: 'Plan the trip (booked)' })
  })

  for (const seed of [21, 22]) {
    it(`two devices with lost responses converge with no duplicates (seed ${seed})`, async () => {
      let a = seed
      const random = () => {
        a = (a * 1103515245 + 12345) % 2 ** 31
        return a / 2 ** 31
      }
      const user = await createSignedInUser(t.db)
      const devices = [new Device(user.token), new Device(user.token)]
      const ids = ['a', 'b', 'c', 'd']
      const used = new Set<number>()

      for (let step = 0; step < 60; step++) {
        const d = devices[Math.floor(random() * 2)]
        if (random() < 0.55) {
          const id = ids[Math.floor(random() * ids.length)]
          let ms: number
          do ms = 1 + Math.floor(random() * 3_600_000)
          while (used.has(ms))
          used.add(ms)
          const known = d.storage.live('task').has(id)
          d.storage.write(known && random() < 0.3 ? remove(id, ms) : upsert(id, ms, `v${step}`))
        } else {
          d.loseNextResponse = random() < 0.25
          await d.engine.syncNow()
        }
      }
      for (let round = 0; round < 3; round++) for (const d of devices) await d.engine.syncNow()

      const server = await app.inject({ method: 'GET', url: '/tasks?limit=500', headers: user.headers })
      const serverTitles = Object.fromEntries(
        (server.json().items as Task[]).map((task) => [task.id, task.title]).sort()
      )
      for (const d of devices) {
        expect(d.storage.outbox).toEqual([])
        expect(titles(d.storage.live('task'))).toEqual(serverTitles)
      }
      // One row per id: retries never duplicated anything.
      expect((server.json().items as Task[]).length).toBe(Object.keys(serverTitles).length)
    })
  }
})

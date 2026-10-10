import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { Project, SyncMutation } from '@ekagram/contract'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { App } from '../app'
import { sessions } from '../db/schema'
import { createTestApp } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { createSession, createSignedInUser } from '../test/factories'
import {
  LISTENER_APPLICATION_NAME,
  createSyncHub,
  createSyncListener,
  type LiveStreamOptions,
  type SyncListener
} from './live'
import { sql } from 'drizzle-orm'

// Real-time sync (#245) over real HTTP: streams opened with fetch against listening apps. Two apps on
// one database stand for two API replicas; every notice goes through Postgres.

let t: TestDatabase
const running: { app: App; listener: SyncListener }[] = []

async function startApp(
  options?: LiveStreamOptions,
  listenerOptions: Partial<Parameters<typeof createSyncListener>[0]> = {}
) {
  const hub = createSyncHub()
  const { app } = await createTestApp(t, { live: { hub, options } })
  const listener = createSyncListener({ databaseUrl: t.url, hub, log: app.log, ...listenerOptions })
  await listener.start()
  await app.listen({ host: '127.0.0.1', port: 0 })
  running.push({ app, listener })
  return { app, hub, base: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}` }
}

let one: Awaited<ReturnType<typeof startApp>>
let two: Awaited<ReturnType<typeof startApp>>

beforeAll(async () => {
  t = await createTestDatabase()
  one = await startApp()
  two = await startApp()
})

afterAll(async () => {
  for (const { app, listener } of running) {
    await app.close()
    await listener.close()
  }
  await t?.destroy()
})

/** An open stream: its events by name, the raw text, and whether the server closed it. */
async function listen(base: string, headers: Record<string, string>) {
  const abort = new AbortController()
  const res = await fetch(`${base}/sync/events`, { headers, signal: abort.signal })
  let raw = ''
  let closed = false
  if (res.ok) {
    void (async () => {
      const reader = res.body!.getReader()
      const decoder = new TextDecoder()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          raw += decoder.decode(value, { stream: true })
        }
      } catch {
        // Aborted by the test.
      }
      closed = true
    })()
  }
  const events = () =>
    raw
      .split('\n\n')
      .map((block) => /^event: (.+)$/m.exec(block)?.[1])
      .filter((name): name is string => !!name)
  const count = (name: string) => events().filter((e) => e === name).length
  return {
    status: res.status,
    requestId: res.headers.get('x-request-id'),
    body: (res.ok ? null : await res.json()) as { error?: unknown } | null,
    raw: () => raw,
    count,
    closed: () => closed,
    close: () => abort.abort(),
    /** Waits until `check` holds (or fails after `ms`). */
    async until(check: () => boolean, ms = 3000) {
      const end = Date.now() + ms
      while (!check()) {
        if (Date.now() > end) throw new Error(`Timed out; stream so far: ${JSON.stringify(raw)}`)
        await new Promise((r) => setTimeout(r, 20))
      }
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const project = (): Project => {
  const at = new Date(Date.now() - 1000).toISOString()
  return { id: randomUUID(), name: 'P', color: '#4f46e5', createdAt: at, updatedAt: at }
}
const upsert = (data: Project): SyncMutation => ({ mutationId: randomUUID(), op: 'upsert', entity: 'project', data })

async function push(app: App, headers: Record<string, string>, mutations: SyncMutation[]) {
  const res = await app.inject({ method: 'POST', url: '/sync/push', headers, payload: { mutations } })
  expect(res.statusCode, res.body).toBe(200)
}

describe('GET /sync/events', () => {
  it("tells a device when another of the account's devices changes something, on any replica", async () => {
    const user = await createSignedInUser(t.db)
    const laptop = await createSession(t.db, user.id)
    const stream = await listen(two.base, user.headers)
    expect(stream.status).toBe(200)
    expect(stream.requestId).toBeTruthy()
    await stream.until(() => stream.count('ready') === 1)

    // Pushed through the other replica: the notice reaches this one through Postgres.
    await push(one.app, laptop.headers, [upsert(project())])
    await stream.until(() => stream.count('changed') === 1)

    // A REST write (the web's online routes, AI actions) is a change too.
    const rest = await one.app.inject({
      method: 'POST',
      url: '/projects',
      headers: laptop.headers,
      payload: { name: 'From REST', color: '#4f46e5' }
    })
    expect(rest.statusCode, rest.body).toBe(201)
    await stream.until(() => stream.count('changed') === 2)
    stream.close()
  })

  it("says nothing about another account's changes, and one notice for a whole push", async () => {
    const user = await createSignedInUser(t.db)
    const other = await createSignedInUser(t.db)
    const phone = await createSession(t.db, user.id)
    const stream = await listen(one.base, user.headers)
    await stream.until(() => stream.count('ready') === 1)

    await push(one.app, other.headers, [upsert(project())])
    await sleep(500)
    expect(stream.count('changed')).toBe(0)

    await push(
      one.app,
      phone.headers,
      Array.from({ length: 50 }, () => upsert(project()))
    )
    await stream.until(() => stream.count('changed') === 1)
    await sleep(700)
    expect(stream.count('changed')).toBe(1)
    stream.close()
  })

  it('doesn’t tell a device about its own push, or about a push that changed nothing', async () => {
    const user = await createSignedInUser(t.db)
    const other = await createSession(t.db, user.id)
    const stream = await listen(one.base, user.headers)
    await stream.until(() => stream.count('ready') === 1)

    const mine = project()
    await push(one.app, user.headers, [upsert(mine)])
    await sleep(600)
    expect(stream.count('changed')).toBe(0)

    // The other device sends a copy older than the server's: nothing is written, nothing to tell.
    const stale = { ...mine, name: 'Older', updatedAt: new Date(Date.parse(mine.updatedAt) - 60_000).toISOString() }
    await push(one.app, other.headers, [upsert(stale)])
    await sleep(600)
    expect(stream.count('changed')).toBe(0)

    await push(one.app, other.headers, [upsert(project())])
    await stream.until(() => stream.count('changed') === 1)
    stream.close()
  })

  it('refuses a request without a session, and a device past the plan’s limit', async () => {
    const anonymous = await listen(one.base, {})
    expect(anonymous.status).toBe(401)

    const user = await createSignedInUser(t.db)
    const second = await createSession(t.db, user.id)
    const third = await createSession(t.db, user.id)
    for (const who of [user, second]) {
      expect(
        (await one.app.inject({ method: 'GET', url: '/sync/pull?since=0', headers: who.headers })).statusCode
      ).toBe(200)
    }
    const refused = await listen(one.base, third.headers)
    expect(refused.status).toBe(403)
    expect(refused.body?.error).toMatchObject({ code: 'device_limit' })
  })

  it('closes the stream when its session ends, whichever replica ends it', async () => {
    const user = await createSignedInUser(t.db)
    const stream = await listen(one.base, user.headers)
    await stream.until(() => stream.count('ready') === 1)
    expect(one.hub.size()).toBeGreaterThan(0)

    // Signed out (or signed out from Settings on another device): the session row goes.
    const before = one.hub.size()
    await t.db.delete(sessions).where(eq(sessions.token, user.token))
    await stream.until(() => stream.closed())
    expect(stream.count('reconnect')).toBe(0) // not asked back: it's signed out
    await stream.until(() => one.hub.size() === before - 1)
  })

  it('pings to stay open, and asks the device back when the stream reaches its lifetime', async () => {
    const short = await startApp({
      heartbeatMs: 100,
      maxLifetimeMs: 450,
      lifetimeJitterMs: 0,
      reconnectSpreadMs: 0
    })
    const user = await createSignedInUser(t.db)
    const stream = await listen(short.base, user.headers)
    await stream.until(() => stream.raw().includes(': ping'))
    await stream.until(() => stream.closed())
    expect(stream.raw()).toContain('event: reconnect\ndata: {"inMs":0}')
    // Ended by the server, it's gone from the hub too.
    await stream.until(() => short.hub.size() === 0)
  })

  it('asks every device back, after a spread-out delay, when the server shuts down', async () => {
    const closing = await startApp({ reconnectSpreadMs: 5000, random: () => 0.5 })
    const user = await createSignedInUser(t.db)
    const stream = await listen(closing.base, user.headers)
    await stream.until(() => stream.count('ready') === 1)

    const started = Date.now()
    await closing.app.close()
    expect(Date.now() - started).toBeLessThan(2000) // open streams don't hold the shutdown
    await stream.until(() => stream.closed())
    expect(stream.raw()).toContain('event: reconnect\ndata: {"inMs":2500}')
  })

  it('reconnects when the database drops its listening connection, and has every device catch up', async () => {
    const failover = await startApp(undefined, { catchUpSpreadMs: 0 })
    const user = await createSignedInUser(t.db)
    const phone = await createSession(t.db, user.id)
    const stream = await listen(failover.base, user.headers)
    await stream.until(() => stream.count('ready') === 1)

    // As in a database failover: every listening connection goes.
    await t.db.execute(
      sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
          WHERE application_name = ${LISTENER_APPLICATION_NAME} AND datname = current_database()`
    )
    // Back within the backoff, it tells every stream to sync (notices may have been missed)...
    await stream.until(() => stream.count('changed') === 1, 5000)
    // ...and notices flow again.
    await push(failover.app, phone.headers, [upsert(project())])
    await stream.until(() => stream.count('changed') >= 2, 5000)
    stream.close()
  })

  it('is not there when real-time sync is off: devices keep polling', async () => {
    const { app } = await createTestApp(t)
    const user = await createSignedInUser(t.db)
    const res = await app.inject({ method: 'GET', url: '/sync/events', headers: user.headers })
    expect(res.statusCode).toBe(404)
    await app.close()
  })
})

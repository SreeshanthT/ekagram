import { randomUUID } from 'node:crypto'
import type { Entitlements, Project, SyncMutation, SyncMutationResult } from '@ekagram/contract'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { App } from '../app'
import { adminAuditLog, entitlements, projects, sessions, syncDevices, users } from '../db/schema'
import { createTestApp } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import {
  createNote,
  createProject,
  createSession,
  createSignedInUser,
  createTask,
  type TestSession
} from '../test/factories'

let t: TestDatabase
let app: App
let admin: TestSession & { id: string }

beforeAll(async () => {
  t = await createTestDatabase()
  ;({ app } = await createTestApp(t))
  admin = await createSignedInUser(t.db, { admin: true })
})

afterAll(async () => {
  await app?.close()
  await t?.destroy()
})

type Headers = Record<string, string>

const now = () => new Date(Date.now() - 1000).toISOString()

const newProject = (): Project => {
  const at = now()
  return { id: randomUUID(), name: 'P', color: '#4f46e5', createdAt: at, updatedAt: at }
}
const upsert = (data: Project): SyncMutation => ({ mutationId: randomUUID(), op: 'upsert', entity: 'project', data })
const remove = (id: string): SyncMutation => ({
  mutationId: randomUUID(),
  op: 'delete',
  entity: 'project',
  id,
  updatedAt: new Date().toISOString()
})

async function push(who: Headers, mutations: SyncMutation[]): Promise<SyncMutationResult[]> {
  const res = await app.inject({ method: 'POST', url: '/sync/push', headers: who, payload: { mutations } })
  expect(res.statusCode, res.body).toBe(200)
  return res.json().results
}

const pull = (who: Headers) => app.inject({ method: 'GET', url: '/sync/pull?since=0', headers: who })

async function entitlementsOf(who: Headers): Promise<Entitlements> {
  const res = await app.inject({ method: 'GET', url: '/me/entitlements', headers: who })
  expect(res.statusCode, res.body).toBe(200)
  return res.json()
}

const asAdmin = (method: 'GET' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, headers: admin.headers, ...(payload ? { payload } : {}) })

async function setPlanLimits(plan: 'free' | 'pro', limits: Record<string, unknown>) {
  const res = await asAdmin('PATCH', `/admin/plans/${plan}/limits`, limits)
  expect(res.statusCode, res.body).toBe(200)
}

describe('GET /me/entitlements', () => {
  it('starts on free with the default limits and counts what the account has', async () => {
    const user = await createSignedInUser(t.db)
    await createProject(t.db, user.id)
    const e = await entitlementsOf(user.headers)
    expect(e).toMatchObject({ plan: 'free', source: null, periodEnd: null, overLimit: [] })
    expect(e.limits['projects.active']).toBe(5)
    expect(e.limits['ads.shown']).toBe(true)
    expect(e.usage).toMatchObject({ 'projects.active': 1, 'tasks.active': 0, 'devices.synced': 0 })
  })

  it('needs a signed-in user', async () => {
    expect((await app.inject({ method: 'GET', url: '/me/entitlements' })).statusCode).toBe(401)
  })
})

describe('limits on sync', () => {
  it('rejects a new record past the limit but still allows edits and deletes', async () => {
    const user = await createSignedInUser(t.db)
    await asAdmin('PUT', `/admin/users/${user.id}/limits/projects.active`, { value: 2, reason: 'test' })
    const [a, b, c] = [newProject(), newProject(), newProject()]
    const results = await push(user.headers, [upsert(a), upsert(b), upsert(c)])
    expect(results.map((r) => [r.status, r.reason])).toEqual([
      ['applied', undefined],
      ['applied', undefined],
      ['rejected', 'limit_reached']
    ])
    // Editing a live project is never limited.
    const [edit] = await push(user.headers, [upsert({ ...a, name: 'Renamed', updatedAt: new Date().toISOString() })])
    expect(edit.status).toBe('applied')
    // Deleting one makes room.
    expect((await push(user.headers, [remove(b.id)]))[0].status).toBe('applied')
    expect((await push(user.headers, [upsert({ ...c, updatedAt: new Date().toISOString() })]))[0].status).toBe(
      'applied'
    )
  })

  it('keeps everything when a limit is lowered below what an account has, and stops new ones', async () => {
    const user = await createSignedInUser(t.db)
    for (let i = 0; i < 3; i++) await createProject(t.db, user.id)
    await asAdmin('PUT', `/admin/users/${user.id}/limits/projects.active`, { value: 1, reason: 'test' })

    const e = await entitlementsOf(user.headers)
    expect(e.usage['projects.active']).toBe(3)
    expect(e.overLimit).toEqual(['projects.active'])
    expect((await push(user.headers, [upsert(newProject())]))[0].reason).toBe('limit_reached')
    const listed = await app.inject({ method: 'GET', url: '/projects', headers: user.headers })
    expect(listed.json().items).toHaveLength(3)

    // Lifting it applies at once.
    const lifted = await asAdmin('DELETE', `/admin/users/${user.id}/limits/projects.active`)
    expect(lifted.statusCode).toBe(204)
    expect((await push(user.headers, [upsert(newProject())]))[0].status).toBe('applied')
  })

  it("applies an admin's change to a plan without waiting for the cache", async () => {
    const user = await createSignedInUser(t.db)
    await setPlanLimits('free', { 'savedFilters.active': 0 })
    try {
      const filter = { id: randomUUID(), name: 'F', tags: ['x'], updatedAt: now() }
      const results = await push(user.headers, [
        { mutationId: randomUUID(), op: 'upsert', entity: 'savedFilter', data: filter }
      ])
      expect(results[0].reason).toBe('limit_reached')
    } finally {
      await setPlanLimits('free', { 'savedFilters.active': 3 })
    }
  })

  it('lifts the limits for Pro, and drops back to free when Pro ends', async () => {
    const user = await createSignedInUser(t.db)
    await asAdmin('PUT', `/admin/users/${user.id}/limits/projects.active`, { value: 7, reason: 'test' })
    const granted = await asAdmin('PUT', `/admin/users/${user.id}/entitlement`, { plan: 'pro', periodEnd: null })
    expect(granted.statusCode, granted.body).toBe(200)
    expect(granted.json()).toMatchObject({ plan: 'pro', source: 'comp' })
    // An override still beats the plan.
    expect(granted.json().limits['projects.active']).toBe(7)
    expect(granted.json().limits['tasks.active']).toBeNull()
    expect(granted.json().limits['ads.shown']).toBe(false)

    await t.db
      .update(entitlements)
      .set({ periodEnd: new Date(Date.now() - 1000) })
      .where(eq(entitlements.userId, user.id))
    expect((await entitlementsOf(user.headers)).plan).toBe('free')
  })
})

describe('notes (#140)', () => {
  const note = (kind: 'note' | 'sticky'): SyncMutation => {
    const at = now()
    return {
      mutationId: randomUUID(),
      op: 'upsert',
      entity: 'note',
      data: {
        id: randomUUID(),
        kind,
        title: '',
        body: 'x',
        color: null,
        pinned: false,
        taskId: null,
        eventId: null,
        order: 1,
        createdAt: at,
        updatedAt: at
      }
    }
  }

  it('counts notes and sticky notes together against the free limit of 50', async () => {
    const user = await createSignedInUser(t.db)
    await createNote(t.db, user.id)
    await createNote(t.db, user.id, { kind: 'sticky' })
    const e = await entitlementsOf(user.headers)
    expect(e.limits['notes.active']).toBe(50)
    expect(e.usage['notes.active']).toBe(2)
  })

  it('refuses a new note past the limit, on sync and on REST, but allows edits', async () => {
    const user = await createSignedInUser(t.db)
    await asAdmin('PUT', `/admin/users/${user.id}/limits/notes.active`, { value: 2, reason: 'test' })
    const [a, b, c] = [note('note'), note('sticky'), note('note')]
    const results = await push(user.headers, [a, b, c])
    expect(results.map((r) => [r.status, r.reason])).toEqual([
      ['applied', undefined],
      ['applied', undefined],
      ['rejected', 'limit_reached']
    ])
    const edited = {
      ...a,
      mutationId: randomUUID(),
      data: { ...(a as { data: object }).data, body: 'edited', updatedAt: new Date().toISOString() }
    } as SyncMutation
    expect((await push(user.headers, [edited]))[0].status).toBe('applied')

    const refused = await app.inject({
      method: 'POST',
      url: '/notes',
      headers: user.headers,
      payload: { kind: 'note', title: 'Three', body: '' }
    })
    expect(refused.statusCode).toBe(403)
    expect(refused.json().error).toMatchObject({ code: 'limit_reached', details: { limit: 'notes.active', max: 2 } })
  })
})

describe('synced devices', () => {
  it('lets the first devices sync and turns later ones away until one signs out', async () => {
    const user = await createSignedInUser(t.db)
    const second = await createSession(t.db, user.id)
    const third = await createSession(t.db, user.id)
    expect((await pull(user.headers)).statusCode).toBe(200)
    expect((await pull(second.headers)).statusCode).toBe(200)

    const refused = await pull(third.headers)
    expect(refused.statusCode).toBe(403)
    expect(refused.json().error).toMatchObject({ code: 'device_limit', details: { limit: 2 } })
    const pushed = await app.inject({
      method: 'POST',
      url: '/sync/push',
      headers: third.headers,
      payload: { mutations: [upsert(newProject())] }
    })
    expect(pushed.statusCode).toBe(403)
    // The first two keep their slots whatever the third does.
    expect((await pull(user.headers)).statusCode).toBe(200)
    // Use counts the devices syncing; the one waiting learns it from its own refusal (#243).
    const e = await entitlementsOf(user.headers)
    expect(e.usage['devices.synced']).toBe(2)
    expect(e.overLimit).not.toContain('devices.synced')

    // Signing the second device out frees its slot.
    await t.db.delete(sessions).where(eq(sessions.token, second.token))
    expect((await pull(third.headers)).statusCode).toBe(200)
  })

  it('does not count a signed-out or expired session', async () => {
    const user = await createSignedInUser(t.db)
    const old = await createSession(t.db, user.id)
    expect((await pull(old.headers)).statusCode).toBe(200)
    await t.db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.token, old.token))
    const other = await createSession(t.db, user.id)
    expect((await pull(user.headers)).statusCode).toBe(200)
    expect((await pull(other.headers)).statusCode).toBe(200)
  })

  /** Marks a device as last synced `days` ago. */
  async function lastSynced(session: TestSession, days: number) {
    const [row] = await t.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.token, session.token))
    await t.db
      .update(syncDevices)
      .set({ lastSyncedAt: new Date(Date.now() - days * 24 * 60 * 60 * 1000) })
      .where(eq(syncDevices.sessionId, row!.id))
  }

  it('frees the place of a device unused for 7 days, and queues it behind the others when it returns (#243)', async () => {
    const user = await createSignedInUser(t.db)
    const forgotten = await createSession(t.db, user.id)
    const third = await createSession(t.db, user.id)
    expect((await pull(forgotten.headers)).statusCode).toBe(200)
    expect((await pull(user.headers)).statusCode).toBe(200)
    expect((await pull(third.headers)).statusCode).toBe(403)

    // Signed in still, but unused for a week: it stops counting.
    await lastSynced(forgotten, 8)
    expect((await pull(third.headers)).statusCode).toBe(200)
    const e = await entitlementsOf(user.headers)
    expect(e.usage['devices.synced']).toBe(2)
    expect(e.overLimit).not.toContain('devices.synced')

    // Back again: behind the two in use, so it waits.
    const back = await pull(forgotten.headers)
    expect(back.statusCode).toBe(403)
    expect(back.json().error).toMatchObject({ code: 'device_limit' })
    expect((await pull(user.headers)).statusCode).toBe(200)
    expect((await pull(third.headers)).statusCode).toBe(200)
  })

  it('never lets a refused device that keeps retrying hold a place, or jump the line', async () => {
    const user = await createSignedInUser(t.db)
    const second = await createSession(t.db, user.id)
    const waiting = await createSession(t.db, user.id)
    expect((await pull(user.headers)).statusCode).toBe(200)
    expect((await pull(second.headers)).statusCode).toBe(200)
    expect((await pull(waiting.headers)).statusCode).toBe(403)
    expect((await pull(waiting.headers)).statusCode).toBe(403) // retrying doesn't make it "in use"

    // Both in use go quiet for a week and come back before the waiting one tries again: they take the
    // places, and it still waits. Never three on a plan of two.
    await lastSynced(user, 8)
    await lastSynced(second, 8)
    expect((await pull(user.headers)).statusCode).toBe(200)
    expect((await pull(second.headers)).statusCode).toBe(200)
    expect((await pull(waiting.headers)).statusCode).toBe(403)
    expect((await entitlementsOf(user.headers)).usage['devices.synced']).toBe(2)

    // Had it tried first, a freed place would have been its.
    await lastSynced(second, 8)
    expect((await pull(waiting.headers)).statusCode).toBe(200)
    expect((await pull(second.headers)).statusCode).toBe(403)
  })

  it('keeps a device in use counted, writing its last sync at most hourly', async () => {
    const user = await createSignedInUser(t.db)
    expect((await pull(user.headers)).statusCode).toBe(200)
    const [session] = await t.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.token, user.token))
    const read = async () =>
      (await t.db.select().from(syncDevices).where(eq(syncDevices.sessionId, session!.id)))[0]!.lastSyncedAt!
    const first = await read()
    expect((await pull(user.headers)).statusCode).toBe(200)
    expect(await read()).toEqual(first) // within the hour: not written again

    await lastSynced(user, 6) // nearly idle, still in use
    expect((await pull(user.headers)).statusCode).toBe(200)
    expect((await read()).getTime()).toBeGreaterThan(Date.now() - 60_000)
  })
})

describe('limits on the REST routes', () => {
  it('refuses a create past the limit, but a retried create still returns the record', async () => {
    const user = await createSignedInUser(t.db)
    await asAdmin('PUT', `/admin/users/${user.id}/limits/projects.active`, { value: 1, reason: 'test' })
    const post = (body: object) =>
      app.inject({ method: 'POST', url: '/projects', headers: user.headers, payload: body })
    const id = randomUUID()
    expect((await post({ id, name: 'One', color: '#4f46e5' })).statusCode).toBe(201)
    const refused = await post({ name: 'Two', color: '#4f46e5' })
    expect(refused.statusCode).toBe(403)
    expect(refused.json().error).toMatchObject({ code: 'limit_reached', details: { limit: 'projects.active', max: 1 } })
    expect((await post({ id, name: 'One', color: '#4f46e5' })).statusCode).toBe(200)
    const listed = await app.inject({ method: 'GET', url: '/projects', headers: user.headers })
    expect(listed.json().items).toHaveLength(1)
  })

  it('refuses restoring a task past the limit, and leaves it deleted', async () => {
    const user = await createSignedInUser(t.db)
    await asAdmin('PUT', `/admin/users/${user.id}/limits/tasks.active`, { value: 1, reason: 'test' })
    const deleted = await createTask(t.db, user.id)
    await app.inject({ method: 'DELETE', url: `/tasks/${deleted.id}`, headers: user.headers })
    await createTask(t.db, user.id)
    const res = await app.inject({ method: 'POST', url: `/tasks/${deleted.id}/restore`, headers: user.headers })
    expect(res.statusCode).toBe(403)
    const get = await app.inject({ method: 'GET', url: `/tasks/${deleted.id}`, headers: user.headers })
    expect(get.statusCode).toBe(404)
  })
})

describe('limits within one push', () => {
  it('counts a delete earlier in the same push as room for a new record', async () => {
    const user = await createSignedInUser(t.db)
    await asAdmin('PUT', `/admin/users/${user.id}/limits/projects.active`, { value: 1, reason: 'test' })
    // Edited a minute ago: the delete (stamped now) must be strictly newer, even within one millisecond.
    const minuteAgo = new Date(Date.now() - 60_000).toISOString()
    const existing = await createProject(t.db, user.id, { createdAt: minuteAgo, updatedAt: minuteAgo })
    const results = await push(user.headers, [remove(existing.id), upsert(newProject()), upsert(newProject())])
    expect(results.map((r) => r.reason ?? r.status)).toEqual(['applied', 'applied', 'limit_reached'])
  })

  it('answers stale (with the current record), not limit_reached, for an edit older than a delete', async () => {
    const user = await createSignedInUser(t.db)
    await asAdmin('PUT', `/admin/users/${user.id}/limits/projects.active`, { value: 1, reason: 'test' })
    await createProject(t.db, user.id)
    const old = await createProject(t.db, user.id)
    // Deleted on the server since; the device still has the older copy and pushes an edit of it.
    const later = new Date(Date.parse(old.updatedAt) + 1000)
    await t.db.update(projects).set({ deletedAt: later, updatedAt: later }).where(eq(projects.id, old.id))
    const [result] = await push(user.headers, [upsert({ ...old, name: 'Offline edit' })])
    expect(result.status).toBe('stale')
    expect(result.current).toMatchObject({ id: old.id, deleted: true })
  })
})

describe('admin', () => {
  it('lists every limit with its plan values and defaults', async () => {
    const res = await asAdmin('GET', '/admin/plans')
    expect(res.statusCode).toBe(200)
    const projects = res.json().limits.find((l: { key: string }) => l.key === 'projects.active')
    expect(projects).toMatchObject({ kind: 'count', enforced: true, defaults: { free: 5, pro: null } })
  })

  it('changes a plan and records who changed what', async () => {
    const res = await asAdmin('PATCH', '/admin/plans/pro/limits', { 'ai.requestsPerMonth': 1000 })
    expect(res.statusCode, res.body).toBe(200)
    const ai = res.json().limits.find((l: { key: string }) => l.key === 'ai.requestsPerMonth')
    expect(ai.values.pro).toBe(1000)
    const [entry] = await t.db.select().from(adminAuditLog).where(eq(adminAuditLog.target, 'plan:pro'))
    expect(entry).toMatchObject({
      actorId: admin.id,
      action: 'plan.limits.update',
      before: { 'ai.requestsPerMonth': 500 },
      after: { 'ai.requestsPerMonth': 1000 }
    })
  })

  it('refuses values that do not fit the limit, and unknown limits or plans', async () => {
    for (const [url, body] of [
      ['/admin/plans/free/limits', { 'projects.active': true }],
      ['/admin/plans/free/limits', { 'ads.shown': 3 }],
      ['/admin/plans/free/limits', { 'projects.active': -1 }],
      ['/admin/plans/free/limits', { 'no.such.limit': 1 }],
      ['/admin/plans/gold/limits', { 'projects.active': 1 }]
    ] as const) {
      const res = await asAdmin('PATCH', url, body)
      expect(res.statusCode, `${url} ${JSON.stringify(body)}`).toBe(400)
    }
    const user = await createSignedInUser(t.db)
    const flag = await asAdmin('PUT', `/admin/users/${user.id}/limits/ads.shown`, { value: 5, reason: 'x' })
    expect(flag.statusCode).toBe(400)
    const missing = await asAdmin('PUT', `/admin/users/nobody/limits/ads.shown`, { value: false, reason: 'x' })
    expect(missing.statusCode).toBe(404)
  })

  it("won't replace or remove a paid subscription", async () => {
    const user = await createSignedInUser(t.db)
    await t.db.insert(entitlements).values({ userId: user.id, plan: 'pro', source: 'razorpay', status: 'active' })
    expect(
      (await asAdmin('PUT', `/admin/users/${user.id}/entitlement`, { plan: 'pro', periodEnd: null })).statusCode
    ).toBe(409)
    expect((await asAdmin('DELETE', `/admin/users/${user.id}/entitlement`)).statusCode).toBe(409)
  })

  it('can give Pro to an account whose paid subscription has run out', async () => {
    const user = await createSignedInUser(t.db)
    await t.db.insert(entitlements).values({
      userId: user.id,
      plan: 'pro',
      source: 'razorpay',
      status: 'canceled',
      periodEnd: new Date(Date.now() - 1000)
    })
    const res = await asAdmin('PUT', `/admin/users/${user.id}/entitlement`, { plan: 'pro', periodEnd: null })
    expect(res.statusCode, res.body).toBe(200)
    expect(res.json()).toMatchObject({ plan: 'pro', source: 'comp' })
  })

  it("erases an account's audit entries with the account", async () => {
    const user = await createSignedInUser(t.db)
    await asAdmin('PUT', `/admin/users/${user.id}/limits/tasks.active`, { value: 9, reason: 'beta tester' })
    const about = () => t.db.select().from(adminAuditLog).where(eq(adminAuditLog.subjectUserId, user.id))
    expect(await about()).toHaveLength(1)
    await t.db.delete(users).where(eq(users.id, user.id))
    expect(await about()).toHaveLength(0)
  })

  it('is for admins only', async () => {
    const user = await createSignedInUser(t.db)
    for (const [method, url] of [
      ['GET', '/admin/plans'],
      ['PATCH', '/admin/plans/free/limits'],
      ['PUT', `/admin/users/${user.id}/entitlement`],
      ['GET', `/admin/users/${user.id}/entitlements`]
    ] as const) {
      const res = await app.inject({ method, url, headers: user.headers, payload: method === 'GET' ? undefined : {} })
      expect(res.statusCode, `${method} ${url}`).toBe(403)
    }
  })
})

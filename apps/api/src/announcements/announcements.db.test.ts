import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { App } from '../app'
import { adminAuditLog, announcements, entitlements } from '../db/schema'
import { createTestApp } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { createSignedInUser } from '../test/factories'

let t: TestDatabase
let app: App
let admin: Awaited<ReturnType<typeof createSignedInUser>>
let free: Awaited<ReturnType<typeof createSignedInUser>>
let pro: Awaited<ReturnType<typeof createSignedInUser>>

beforeAll(async () => {
  t = await createTestDatabase()
  ;({ app } = await createTestApp(t))
  admin = await createSignedInUser(t.db, { admin: true })
  free = await createSignedInUser(t.db)
  pro = await createSignedInUser(t.db)
  await t.db.insert(entitlements).values({ userId: pro.id, plan: 'pro', source: 'comp', status: 'active' })
})

afterAll(async () => {
  await app?.close()
  await t?.destroy()
})

beforeEach(async () => {
  await t.db.delete(announcements)
})

const hour = 60 * 60 * 1000
const input = (over: Record<string, unknown> = {}) => ({
  title: 'Maintenance tonight',
  body: 'Sync pauses for 10 minutes at 22:00 UTC.',
  kind: 'banner',
  platforms: [],
  plans: [],
  startsAt: new Date(Date.now() - hour).toISOString(),
  endsAt: null,
  published: true,
  ...over
})
const create = async (over: Record<string, unknown> = {}, who = admin) =>
  app.inject({ method: 'POST', url: '/admin/announcements', headers: who.headers, payload: input(over) })
const seen = async (platform: string, who?: { headers: Record<string, string> }) => {
  const res = await app.inject({ method: 'GET', url: `/announcements?platform=${platform}`, headers: who?.headers })
  expect(res.statusCode, res.body).toBe(200)
  return (res.json().announcements as { title: string }[]).map((a) => a.title)
}

describe('announcements (#160)', () => {
  it('reaches only the platform and plan it targets, signed out counting as Free', async () => {
    await create({ title: 'Everyone' })
    await create({ title: 'Desktop', platforms: ['desktop'] })
    await create({ title: 'Pro on web', platforms: ['web'], plans: ['pro'] })
    await create({ title: 'Free', plans: ['free'] })

    expect((await seen('web')).sort()).toEqual(['Everyone', 'Free'])
    expect((await seen('web', free)).sort()).toEqual(['Everyone', 'Free'])
    expect((await seen('web', pro)).sort()).toEqual(['Everyone', 'Pro on web'])
    expect((await seen('desktop', pro)).sort()).toEqual(['Desktop', 'Everyone'])
    expect((await seen('android')).sort()).toEqual(['Everyone', 'Free'])
  })

  it('shows only published ones inside their window', async () => {
    await create({ title: 'Draft', published: false })
    await create({ title: 'Later', startsAt: new Date(Date.now() + hour).toISOString() })
    await create({
      title: 'Over',
      startsAt: new Date(Date.now() - 2 * hour).toISOString(),
      endsAt: new Date(Date.now() - hour).toISOString()
    })
    await create({ title: 'Now', endsAt: new Date(Date.now() + hour).toISOString() })
    expect(await seen('web')).toEqual(['Now'])
  })

  it('answers only what an app shows, privately cached', async () => {
    await create({ kind: 'modal' })
    const res = await app.inject({ method: 'GET', url: '/announcements?platform=web' })
    expect(res.headers['cache-control']).toBe('private, max-age=60')
    expect(Object.keys(res.json().announcements[0]).sort()).toEqual(['body', 'id', 'kind', 'title'])
    expect((await app.inject({ method: 'GET', url: '/announcements?platform=tv' })).statusCode).toBe(400)
  })

  it('treats an expired session as signed out', async () => {
    await create({ title: 'Free', plans: ['free'] })
    const res = await app.inject({
      method: 'GET',
      url: '/announcements?platform=web',
      headers: { authorization: 'Bearer not-a-session' }
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().announcements.map((a: { title: string }) => a.title)).toEqual(['Free'])
  })

  it('lets only admins write them, with a step-up, every change audited', async () => {
    expect((await create({}, free)).statusCode).toBe(403)
    const fresh = await createSignedInUser(t.db, { admin: true, steppedUp: false })
    expect((await create({}, fresh)).json().error.code).toBe('step_up_required')

    const made = await create({ title: 'First', published: false })
    expect(made.statusCode, made.body).toBe(200)
    const { id } = made.json()
    expect(await seen('web')).toEqual([])

    const put = await app.inject({
      method: 'PUT',
      url: `/admin/announcements/${id}`,
      headers: admin.headers,
      payload: input({ title: 'Published', platforms: ['web', 'web'] })
    })
    expect(put.statusCode, put.body).toBe(200)
    expect(put.json()).toMatchObject({ title: 'Published', platforms: ['web'], published: true })
    expect(await seen('web')).toEqual(['Published'])

    const listed = (await app.inject({ method: 'GET', url: '/admin/announcements', headers: admin.headers })).json()
    expect(listed.announcements.map((a: { id: string }) => a.id)).toEqual([id])

    const del = await app.inject({ method: 'DELETE', url: `/admin/announcements/${id}`, headers: admin.headers })
    expect(del.statusCode).toBe(200)
    expect(
      (await app.inject({ method: 'DELETE', url: `/admin/announcements/${id}`, headers: admin.headers })).statusCode
    ).toBe(404)
    expect(await seen('web')).toEqual([])

    const log = await t.db
      .select()
      .from(adminAuditLog)
      .where(eq(adminAuditLog.target, `announcement:${id}`))
    expect(log.map((e) => e.action).sort()).toEqual([
      'announcement.create',
      'announcement.delete',
      'announcement.update'
    ])
    const update = log.find((e) => e.action === 'announcement.update')!
    expect(update.before).toMatchObject({ title: 'First', published: false })
    expect(update.after).toMatchObject({ title: 'Published', published: true })
  })

  it('refuses an end before its start', async () => {
    const res = await create({ endsAt: new Date(Date.now() - 2 * hour).toISOString() })
    expect(res.statusCode).toBe(400)
  })
})

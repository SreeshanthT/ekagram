import type { RouteOptions } from 'fastify'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { App } from '../app'
import { adminAuditLog } from '../db/schema'
import { createTestApp } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { createAccount, createSession, createSignedInUser, makeAdmin, stepUp } from '../test/factories'
import { STEP_UP_WINDOW_MS } from './stepUp'

let t: TestDatabase
let app: App
const adminRoutes: { method: string; url: string }[] = []

beforeAll(async () => {
  t = await createTestDatabase()
  ;({ app } = await createTestApp(t, {
    onRoute: (route: RouteOptions) => {
      if (!route.url.startsWith('/admin')) return
      for (const method of [route.method].flat()) if (method !== 'HEAD') adminRoutes.push({ method, url: route.url })
    }
  }))
  await app.ready()
})

afterAll(async () => {
  await app?.close()
  await t?.destroy()
})

/** A route's URL with its parameters filled in (any value: the guard answers before they're read). */
const filled = (url: string) => url.replace(/:[a-zA-Z]+/g, 'x')

/** An admin with a real password, signed in but not yet stepped up. */
async function adminWithPassword(password = 'admin-password-123') {
  const id = await createAccount(t.db, `admin-${crypto.randomUUID()}@example.com`, password)
  await makeAdmin(t.db, id)
  return { id, password, ...(await createSession(t.db, id)) }
}

describe('admin access (#153)', () => {
  it('turns away anyone who isn’t an admin, on every admin route', async () => {
    expect(adminRoutes.length).toBeGreaterThan(5)
    const user = await createSignedInUser(t.db)
    for (const { method, url } of adminRoutes) {
      const anonymous = await app.inject({ method: method as 'GET', url: filled(url) })
      expect(anonymous.statusCode, `${method} ${url} anonymous`).toBe(401)
      const signedIn = await app.inject({ method: method as 'GET', url: filled(url), headers: user.headers })
      expect(signedIn.statusCode, `${method} ${url} as a user`).toBe(403)
    }
  })

  it('keeps Better Auth’s own admin endpoints out of reach, however they’re spelled', async () => {
    const admin = await createSignedInUser(t.db, { admin: true })
    for (const url of [
      '/auth/admin/ban-user',
      '/auth/admin/set-role',
      '/auth/admin/impersonate-user',
      '/auth/Admin/remove-user',
      '/auth//admin/set-user-password',
      '/auth/%61dmin/ban-user',
      '/auth/admin'
    ]) {
      const res = await app.inject({ method: 'POST', url, headers: admin.headers, payload: { userId: admin.id } })
      expect(res.statusCode, url).toBe(404)
    }
  })

  it('says who the admin is, and whether they’ve stepped up', async () => {
    const admin = await createSignedInUser(t.db, { admin: true, steppedUp: false })
    const me = await app.inject({ method: 'GET', url: '/admin/me', headers: admin.headers })
    expect(me.statusCode, me.body).toBe(200)
    expect(me.json()).toMatchObject({ id: admin.id, stepUpUntil: null })
  })
})

describe('step-up re-authentication (#153)', () => {
  it('needs the admin’s own password, and writes both outcomes to the audit log', async () => {
    const admin = await adminWithPassword()
    const wrong = await app.inject({
      method: 'POST',
      url: '/admin/step-up',
      headers: admin.headers,
      payload: { password: 'not-it' }
    })
    expect(wrong.statusCode).toBe(403)

    const before = Date.now()
    const right = await app.inject({
      method: 'POST',
      url: '/admin/step-up',
      headers: admin.headers,
      payload: { password: admin.password }
    })
    expect(right.statusCode, right.body).toBe(200)
    const until = Date.parse(right.json().stepUpUntil)
    expect(until).toBeGreaterThanOrEqual(before + STEP_UP_WINDOW_MS - 1000)
    expect(until).toBeLessThanOrEqual(Date.now() + STEP_UP_WINDOW_MS)

    const actions = (await t.db.select().from(adminAuditLog).where(eq(adminAuditLog.actorId, admin.id))).map(
      (e) => e.action
    )
    expect(actions.sort()).toEqual(['admin.step_up', 'admin.step_up_failed'])
  })

  it('stops taking guesses after five wrong passwords', async () => {
    const admin = await adminWithPassword()
    const guess = (password: string) =>
      app.inject({ method: 'POST', url: '/admin/step-up', headers: admin.headers, payload: { password } })
    for (let i = 0; i < 5; i++) expect((await guess(`wrong-${i}`)).statusCode).toBe(403)
    // Even the right one, for a while.
    const locked = await guess(admin.password)
    expect(locked.statusCode).toBe(429)
    expect(locked.json().error.code).toBe('rate_limited')
  })

  it('tells an admin without a password why they can’t confirm, without counting it as a wrong one', async () => {
    const admin = await createSignedInUser(t.db, { admin: true, steppedUp: false }) // no credential, as with Google
    const res = await app.inject({
      method: 'POST',
      url: '/admin/step-up',
      headers: admin.headers,
      payload: { password: 'anything' }
    })
    expect(res.statusCode).toBe(403)
    expect(res.json().error.details).toEqual({ reason: 'no_password' })
    const failures = await t.db.select().from(adminAuditLog).where(eq(adminAuditLog.actorId, admin.id))
    expect(failures).toEqual([])
  })

  it('lets sensitive changes through only within the window', async () => {
    const admin = await adminWithPassword()
    const change = () =>
      app.inject({ method: 'PATCH', url: '/admin/plans/free/limits', headers: admin.headers, payload: {} })

    const without = await change()
    expect(without.statusCode).toBe(403)
    expect(without.json().error.code).toBe('step_up_required')
    // Reading needs no step-up.
    expect((await app.inject({ method: 'GET', url: '/admin/plans', headers: admin.headers })).statusCode).toBe(200)

    await stepUp(t.db, admin.token, new Date(Date.now() - STEP_UP_WINDOW_MS - 1000))
    expect((await change()).statusCode).toBe(403) // too long ago

    const fresh = await app.inject({
      method: 'POST',
      url: '/admin/step-up',
      headers: admin.headers,
      payload: { password: admin.password }
    })
    expect(fresh.statusCode).toBe(200)
    expect((await change()).statusCode).toBe(200)
  })
})

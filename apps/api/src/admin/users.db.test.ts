import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ACCOUNT_DELETION_GRACE_DAYS } from '@ekagram/contract'
import type { App } from '../app'
import { CODE_PREFIX } from '../auth/desktopSignIn'
import { adminAuditLog, sessions, userActivityDays, users, verifications } from '../db/schema'
import { createTestApp } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { createAccount, createSession, createSignedInUser } from '../test/factories'

let t: TestDatabase
let app: App
let admin: Awaited<ReturnType<typeof createSignedInUser>>

beforeAll(async () => {
  t = await createTestDatabase()
  ;({ app } = await createTestApp(t))
  admin = await createSignedInUser(t.db, { admin: true })
})

afterAll(async () => {
  await app?.close()
  await t?.destroy()
})

const get = (url: string, who = admin) => app.inject({ method: 'GET', url, headers: who.headers })
const post = (url: string, payload: object = {}, who = admin) =>
  app.inject({ method: 'POST', url, headers: who.headers, payload })
const signIn = (email: string, password: string) =>
  app.inject({ method: 'POST', url: '/auth/sign-in/email', payload: { email, password } })

/** A person with a password and a signed-in device. */
async function person(password = 'person-password-123') {
  const email = `person-${crypto.randomUUID()}@example.com`
  const id = await createAccount(t.db, email, password)
  const device = await createSession(t.db, id)
  return { id, email, password, device }
}

const auditFor = (subject: string) => t.db.select().from(adminAuditLog).where(eq(adminAuditLog.subjectUserId, subject))

describe('finding accounts (#157)', () => {
  it('searches email, name and id, takes wildcards literally, and pages', async () => {
    const tag = crypto.randomUUID().slice(0, 8)
    for (let i = 0; i < 3; i++) await createAccount(t.db, `find-${tag}-${i}@example.com`, 'pw-123456789')
    const found = (await get(`/admin/users?q=find-${tag}`)).json()
    expect(found.users).toHaveLength(3)
    expect(found.users[0]).toMatchObject({ plan: 'free', suspended: false, role: 'user' })

    expect((await get(`/admin/users?q=find_${tag}`)).json().users).toHaveLength(0) // _ isn't "any letter"
    const first = (await get(`/admin/users?q=find-${tag}&limit=2`)).json()
    expect(first.users).toHaveLength(2)
    const rest = (await get(`/admin/users?q=find-${tag}&limit=2&before=${first.nextCursor}`)).json()
    expect(rest.users).toHaveLength(1)
    expect(rest.nextCursor).toBeNull()
  })

  it('pages without skipping accounts created in the same instant', async () => {
    const tag = crypto.randomUUID().slice(0, 8)
    const at = new Date('2003-05-05T05:05:05.000Z')
    for (let i = 0; i < 3; i++) {
      await t.db
        .insert(users)
        .values({ id: `tie-${tag}-${i}`, name: 'Tie', email: `tie-${tag}-${i}@example.com`, createdAt: at })
    }
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const page: { users: { id: string }[]; nextCursor: string | null } = (
        await get(`/admin/users?q=tie-${tag}&limit=1${cursor ? `&before=${encodeURIComponent(cursor)}` : ''}`)
      ).json()
      seen.push(...page.users.map((u) => u.id))
      cursor = page.nextCursor
    } while (cursor)
    expect(seen.sort()).toEqual([0, 1, 2].map((i) => `tie-${tag}-${i}`))
    expect((await get('/admin/users?before=not-a-cursor')).statusCode).toBe(400)
  })

  it('shows only live sign-ins, and the last active day however long ago', async () => {
    const p = await person()
    await createSession(t.db, p.id, { expiresAt: new Date(Date.now() - 1000) })
    await t.db.insert(userActivityDays).values({ userId: p.id, day: '2001-01-01' })
    const detail = (await get(`/admin/users/${p.id}`)).json()
    expect(detail.signIns).toHaveLength(1)
    expect(detail).toMatchObject({ activeDaysLast30: 0, lastActiveDay: '2001-01-01' })
  })

  it('shows an account’s plan, sign-ins and recent admin actions', async () => {
    const p = await person()
    const detail = await get(`/admin/users/${p.id}`)
    expect(detail.statusCode, detail.body).toBe(200)
    expect(detail.json()).toMatchObject({
      id: p.id,
      email: p.email,
      suspended: false,
      deletionScheduledFor: null,
      entitlements: { plan: 'free' }
    })
    expect(detail.json().signIns).toHaveLength(1)
    expect((await get('/admin/users/nobody')).statusCode).toBe(404)
  })
})

describe('acting on an account (#157)', () => {
  it('suspends it (it can’t sign in, and its devices are signed out) and restores it', async () => {
    const p = await person()
    expect((await signIn(p.email, p.password)).statusCode).toBe(200)

    const suspended = await post(`/admin/users/${p.id}/suspend`, { reason: 'Spam' })
    expect(suspended.statusCode, suspended.body).toBe(200)
    expect(await t.db.select().from(sessions).where(eq(sessions.userId, p.id))).toEqual([])
    expect((await signIn(p.email, p.password)).statusCode).not.toBe(200)
    expect((await get(`/admin/users/${p.id}`)).json()).toMatchObject({ suspended: true, suspendReason: 'Spam' })

    expect((await post(`/admin/users/${p.id}/restore`)).statusCode).toBe(200)
    expect((await signIn(p.email, p.password)).statusCode).toBe(200)

    const entries = await auditFor(p.id)
    expect(entries.map((e) => e.action)).toEqual(['user.suspend', 'user.restore'])
    expect(entries[0]).toMatchObject({ actorId: admin.id, after: { suspended: true, reason: 'Spam' } })
  })

  it('keeps a suspended account out of the desktop sign-in exchange too', async () => {
    const p = await person()
    // A desktop sign-in finished in the browser, its code not yet exchanged.
    const sha = (v: string) => createHash('sha256').update(v).digest('base64url')
    const pendingCode = async () => {
      const code = randomBytes(24).toString('base64url')
      const verifier = randomBytes(32).toString('base64url')
      await t.db.insert(verifications).values({
        id: randomUUID(),
        identifier: `${CODE_PREFIX}${sha(code)}:${sha(verifier)}`,
        value: p.id,
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
        updatedAt: new Date()
      })
      return { code, verifier }
    }
    const exchange = (body: object) => app.inject({ method: 'POST', url: '/desktop-sign-in/exchange', payload: body })

    const before = await pendingCode()
    expect((await post(`/admin/users/${p.id}/suspend`, { reason: 'Spam' })).statusCode).toBe(200)
    // Suspending removed the code waiting to be exchanged...
    expect((await exchange(before)).statusCode).toBe(400)
    // ...and one made anyway is refused at the exchange.
    const after = await pendingCode()
    const refused = await exchange(after)
    expect(refused.statusCode).toBe(403)
    expect(await t.db.select().from(sessions).where(eq(sessions.userId, p.id))).toEqual([])
  })

  it('signs it out everywhere', async () => {
    const p = await person()
    await createSession(t.db, p.id)
    expect((await post(`/admin/users/${p.id}/sign-out`)).statusCode).toBe(200)
    expect(await t.db.select().from(sessions).where(eq(sessions.userId, p.id))).toEqual([])
    expect((await auditFor(p.id))[0]).toMatchObject({ action: 'user.sign_out', before: { sessions: 2 } })
  })

  it('schedules its deletion with the usual grace period, keeping the first date when asked again', async () => {
    const p = await person()
    const first = await post(`/admin/users/${p.id}/deletion`)
    expect(first.statusCode, first.body).toBe(200)
    const due = Date.parse(first.json().deletionScheduledFor)
    expect(due).toBeGreaterThan(Date.now() + (ACCOUNT_DELETION_GRACE_DAYS - 1) * 86_400_000)
    const again = await post(`/admin/users/${p.id}/deletion`)
    expect(again.json().deletionScheduledFor).toBe(first.json().deletionScheduledFor)
    const [row] = await t.db.select().from(users).where(eq(users.id, p.id))
    expect(row!.deletionRequestedAt).not.toBeNull()
    expect((await auditFor(p.id)).map((e) => e.action)).toEqual(['user.deletion_scheduled', 'user.deletion_scheduled'])
  })

  it('needs a step-up, and never acts on the admin’s own account or another admin’s', async () => {
    const p = await person()
    const fresh = await createSignedInUser(t.db, { admin: true, steppedUp: false })
    const refused = await post(`/admin/users/${p.id}/suspend`, { reason: 'x' }, fresh)
    expect(refused.statusCode).toBe(403)
    expect(refused.json().error.code).toBe('step_up_required')

    expect((await post(`/admin/users/${admin.id}/suspend`, { reason: 'x' })).statusCode).toBe(403)
    const other = await createSignedInUser(t.db, { admin: true })
    expect((await post(`/admin/users/${other.id}/deletion`)).statusCode).toBe(403)
    expect((await post('/admin/users/nobody/sign-out')).statusCode).toBe(404)
    // Nothing was done.
    const [row] = await t.db.select().from(users).where(eq(users.id, other.id))
    expect(row!.deletionRequestedAt).toBeNull()
  })
})

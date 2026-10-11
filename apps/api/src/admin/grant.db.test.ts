import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { App } from '../app'
import { adminAuditLog, users } from '../db/schema'
import { createTestApp } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { createSignedInUser } from '../test/factories'
import { setAdminRole } from './grant'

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

describe('making an admin from the command line (#263)', () => {
  it('grants the role by email (any case), audited, and it works at once', async () => {
    const user = await createSignedInUser(t.db)
    const [{ email }] = await t.db.select({ email: users.email }).from(users).where(eq(users.id, user.id))
    expect((await app.inject({ method: 'GET', url: '/admin/audit', headers: user.headers })).statusCode).toBe(403)

    expect(await setAdminRole(t.db, `  ${email!.toUpperCase()} `, true)).toMatchObject({
      result: 'granted',
      userId: user.id,
      role: 'admin'
    })
    expect((await app.inject({ method: 'GET', url: '/admin/audit', headers: user.headers })).statusCode).toBe(200)
    expect((await setAdminRole(t.db, email!, true)).result).toBe('unchanged')

    const [entry] = await t.db
      .select()
      .from(adminAuditLog)
      .where(eq(adminAuditLog.target, `user:${user.id}`))
    expect(entry).toMatchObject({
      actorId: null,
      action: 'user.role',
      before: { role: 'user' },
      after: { role: 'admin' }
    })
  })

  it('revokes it', async () => {
    const user = await createSignedInUser(t.db, { admin: true })
    const [{ email }] = await t.db.select({ email: users.email }).from(users).where(eq(users.id, user.id))
    expect((await setAdminRole(t.db, email!, false)).result).toBe('revoked')
    expect((await app.inject({ method: 'GET', url: '/admin/audit', headers: user.headers })).statusCode).toBe(403)
  })

  it('says so when there is no such account', async () => {
    expect(await setAdminRole(t.db, 'nobody@example.com', true)).toEqual({ result: 'not_found' })
  })
})

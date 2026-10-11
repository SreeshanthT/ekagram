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

/** A signed-in account, its email verified unless said otherwise. */
const account = async (over: Partial<typeof users.$inferInsert> = {}, admin = false) => {
  const user = await createSignedInUser(t.db, { admin })
  await t.db
    .update(users)
    .set({ emailVerified: true, ...over })
    .where(eq(users.id, user.id))
  const [{ email }] = await t.db.select({ email: users.email }).from(users).where(eq(users.id, user.id))
  return { ...user, email: email! }
}
const audits = (id: string) =>
  t.db
    .select()
    .from(adminAuditLog)
    .where(eq(adminAuditLog.target, `user:${id}`))
const auditPage = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/admin/audit', headers })

describe('making an admin from the command line (#263)', () => {
  it('grants the role by email (any case), audited as the command line, and it works at once', async () => {
    const user = await account()
    expect((await auditPage(user.headers)).statusCode).toBe(403)

    expect(await setAdminRole(t.db, `  ${user.email.toUpperCase()} `, true)).toEqual({
      result: 'granted',
      userId: user.id
    })
    expect((await auditPage(user.headers)).statusCode).toBe(200)
    expect((await setAdminRole(t.db, user.email, true)).result).toBe('unchanged')

    // One entry: the second, unchanged, call recorded nothing.
    expect(await audits(user.id)).toMatchObject([
      { actorId: null, action: 'user.role', before: { role: 'user' }, after: { role: 'admin', by: 'command line' } }
    ])
  })

  it('grants only to an account that verified its email, isn’t suspended and isn’t being deleted', async () => {
    const unverified = await account({ emailVerified: false })
    expect((await setAdminRole(t.db, unverified.email, true)).result).toBe('not_verified')
    const suspended = await account({ banned: true })
    expect((await setAdminRole(t.db, suspended.email, true)).result).toBe('suspended')
    const leaving = await account({ deletionRequestedAt: new Date() })
    expect((await setAdminRole(t.db, leaving.email, true)).result).toBe('deleting')
    for (const u of [unverified, suspended, leaving]) {
      const [row] = await t.db.select({ role: users.role }).from(users).where(eq(users.id, u.id))
      expect(row!.role).toBe('user')
    }
  })

  it('revokes it, but never from the only admin', async () => {
    // Only these two in this database are admins from here on.
    await t.db.update(users).set({ role: 'user' })
    const first = await account({}, true)
    const second = await account({}, true)
    expect((await setAdminRole(t.db, second.email, false)).result).toBe('revoked')
    expect((await auditPage(second.headers)).statusCode).toBe(403)
    expect((await setAdminRole(t.db, first.email, false)).result).toBe('last_admin')
    expect((await auditPage(first.headers)).statusCode).toBe(200)
  })

  it('says so when there is no such account', async () => {
    expect(await setAdminRole(t.db, 'nobody@example.com', true)).toEqual({ result: 'not_found' })
  })
})

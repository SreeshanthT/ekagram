import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { App } from '../app'
import { adminAuditLog, aiUsage, entitlements, focusSessions, userActivityDays, users } from '../db/schema'
import { createTestApp } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { createSignedInUser, createUser } from '../test/factories'
import { audit } from './audit'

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

const asAdmin = (url: string) => app.inject({ method: 'GET', url, headers: admin.headers })

describe('the audit log (#161)', () => {
  it('can’t be edited: the database refuses, and no route changes or deletes an entry', async () => {
    const subject = await createUser(t.db)
    await audit(t.db, admin.id, 'user.note', `user:${subject}`, null, { note: 'first' })
    const [entry] = await t.db.select().from(adminAuditLog).where(eq(adminAuditLog.subjectUserId, subject))
    await expect(
      t.db
        .update(adminAuditLog)
        .set({ after: { note: 'rewritten' } })
        .where(eq(adminAuditLog.id, entry!.id))
    ).rejects.toMatchObject({ cause: { message: 'admin_audit_log is append-only' } })
    await expect(
      t.db.update(adminAuditLog).set({ actorId: null, action: 'other' }).where(eq(adminAuditLog.id, entry!.id))
    ).rejects.toMatchObject({ cause: { message: 'admin_audit_log is append-only' } })

    await expect(t.db.delete(adminAuditLog).where(eq(adminAuditLog.id, entry!.id))).rejects.toMatchObject({
      cause: { message: 'admin_audit_log is append-only' }
    })
    await expect(t.db.execute(sql`TRUNCATE admin_audit_log`)).rejects.toMatchObject({
      cause: { message: 'admin_audit_log is append-only' }
    })

    for (const method of ['PUT', 'PATCH', 'DELETE'] as const) {
      const res = await app.inject({ method, url: `/admin/audit/${entry!.id}`, headers: admin.headers, payload: {} })
      expect(res.statusCode, method).toBe(404)
    }
  })

  it('keeps an entry when its admin’s account goes (without who), and erases it with its subject', async () => {
    const actor = await createUser(t.db)
    const subject = await createUser(t.db)
    await audit(t.db, actor, 'user.suspend', `user:${subject}`)
    await audit(t.db, actor, 'plan.limits', 'plan:free')
    await t.db.delete(users).where(eq(users.id, actor))
    const kept = await t.db.select().from(adminAuditLog).where(eq(adminAuditLog.target, 'plan:free'))
    expect(kept.at(-1)?.actorId).toBeNull()

    await t.db.delete(users).where(eq(users.id, subject))
    expect(await t.db.select().from(adminAuditLog).where(eq(adminAuditLog.subjectUserId, subject))).toEqual([])
  })

  it('lists entries newest first, filtered and a page at a time', async () => {
    const other = await createSignedInUser(t.db, { admin: true })
    const subject = await createUser(t.db)
    for (let i = 0; i < 3; i++) await audit(t.db, other.id, 'user.grant_pro', `user:${subject}`, null, { i })
    await audit(t.db, other.id, 'config.set', 'config:ads.enabled')

    const mine = await asAdmin(`/admin/audit?actor=${other.id}`)
    expect(mine.statusCode, mine.body).toBe(200)
    const entries = mine.json().entries
    expect(entries.map((e: { action: string }) => e.action)).toEqual([
      'config.set',
      'user.grant_pro',
      'user.grant_pro',
      'user.grant_pro'
    ])
    expect(entries[0].actor).toMatchObject({ id: other.id })

    const users_ = await asAdmin(`/admin/audit?actor=${other.id}&action=user.`)
    expect(users_.json().entries).toHaveLength(3)
    const exact = await asAdmin(`/admin/audit?action=config.set&actor=${other.id}`)
    expect(exact.json().entries).toHaveLength(1)
    expect((await asAdmin(`/admin/audit?subject=${subject}`)).json().entries).toHaveLength(3)

    const first = (await asAdmin(`/admin/audit?actor=${other.id}&limit=2`)).json()
    expect(first.entries).toHaveLength(2)
    const second = (await asAdmin(`/admin/audit?actor=${other.id}&limit=2&before=${first.nextCursor}`)).json()
    expect(second.entries).toHaveLength(2)
    expect(second.nextCursor).toBeNull()
    expect(second.entries[1].after).toEqual({ i: 0 })
  })
})

describe('analytics (#161)', () => {
  it('notes the days an account is used, once a day', async () => {
    const user = await createSignedInUser(t.db)
    for (let i = 0; i < 3; i++) await app.inject({ method: 'GET', url: '/me', headers: user.headers })
    // Fire-and-forget: give the write a moment.
    await new Promise((r) => setTimeout(r, 100))
    const days = await t.db.select().from(userActivityDays).where(eq(userActivityDays.userId, user.id))
    expect(days).toEqual([{ userId: user.id, day: new Date().toISOString().slice(0, 10) }])
  })

  it('counts each day, and only aggregates', async () => {
    // A quiet stretch far in the past, so other tests' rows don't count.
    const [a, b] = [await createUser(t.db), await createUser(t.db)]
    await t.db.insert(userActivityDays).values([
      { userId: a, day: '2001-03-01' },
      { userId: b, day: '2001-03-01' },
      { userId: a, day: '2001-03-02' }
    ])
    const at = (day: string, hour: number) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00Z`)
    const session = (userId: string, startedAt: Date, durationSeconds: number) => ({
      id: randomUUID(),
      userId,
      updatedAt: startedAt,
      startedAt,
      durationSeconds
    })
    await t.db
      .insert(focusSessions)
      .values([
        session(a, at('2001-03-01', 9), 1500),
        session(b, at('2001-03-01', 23), 1500),
        { ...session(a, at('2001-03-02', 9), 1500), deletedAt: at('2001-03-02', 10) }
      ])
    const usage = (userId: string, createdAt: Date, status: 'ok' | 'error', costMicros: number) => ({
      id: randomUUID(),
      userId,
      feature: 'check',
      status,
      costMicros,
      createdAt
    })
    await t.db
      .insert(aiUsage)
      .values([
        usage(a, at('2001-03-02', 8), 'ok', 1200),
        usage(a, at('2001-03-02', 9), 'error', 999),
        usage(b, at('2001-03-02', 10), 'ok', 300)
      ])
    await t.db.insert(entitlements).values({
      userId: b,
      plan: 'pro',
      source: 'comp',
      status: 'active',
      createdAt: at('2001-03-02', 12)
    })

    const res = await asAdmin('/admin/analytics?from=2001-03-01&to=2001-03-03')
    expect(res.statusCode, res.body).toBe(200)
    const body = res.json()
    expect(body.days).toEqual([
      {
        day: '2001-03-01',
        activeUsers: 2,
        signUps: 0,
        focusSessions: 2,
        focusMinutes: 50,
        aiRequests: 0,
        aiCostMicros: 0
      },
      {
        day: '2001-03-02',
        activeUsers: 1,
        signUps: 0,
        focusSessions: 0,
        focusMinutes: 0,
        aiRequests: 2,
        aiCostMicros: 1500
      },
      {
        day: '2001-03-03',
        activeUsers: 0,
        signUps: 0,
        focusSessions: 0,
        focusMinutes: 0,
        aiRequests: 0,
        aiCostMicros: 0
      }
    ])
    expect(body.totals).toMatchObject({ activeUsers: 2, focusMinutes: 50, aiRequests: 2, proAccounts: { comp: 1 } })
  })

  it('refuses a backwards, too-long or impossible range', async () => {
    expect((await asAdmin('/admin/analytics?from=2026-02-01&to=2026-01-01')).statusCode).toBe(400)
    expect((await asAdmin('/admin/analytics?from=2024-01-01&to=2026-01-01')).statusCode).toBe(400)
    expect((await asAdmin('/admin/analytics?from=2025-01-01&to=2025-12-31')).statusCode).toBe(200) // 365 days
    expect((await asAdmin('/admin/analytics?from=2026-02-30&to=2026-03-05')).statusCode).toBe(400)
    expect((await asAdmin('/admin/audit?from=2026-13-01')).statusCode).toBe(400)
  })

  it('answers in under 2 seconds at a realistic size', async () => {
    // 3,000 accounts used on 60 days each, 30,000 focus sessions and 10,000 AI requests.
    await t.db.execute(sql`
      INSERT INTO users (id, name, email) SELECT 'load-' || i, 'Load', 'load-' || i || '@example.com'
      FROM generate_series(1, 3000) i`)
    await t.db.execute(sql`
      INSERT INTO user_activity_days (user_id, day)
      SELECT 'load-' || i, date '2002-01-01' + d FROM generate_series(1, 3000) i, generate_series(0, 59) d`)
    await t.db.execute(sql`
      INSERT INTO focus_sessions (user_id, id, updated_at, started_at, duration_seconds)
      SELECT 'load-' || (1 + i % 3000), 'load-s-' || i, now(), timestamptz '2002-01-01' + (i % 60) * interval '1 day', 1500
      FROM generate_series(1, 30000) i`)
    await t.db.execute(sql`
      INSERT INTO ai_usage (id, user_id, feature, status, cost_micros, created_at)
      SELECT 'load-a-' || i, 'load-' || (1 + i % 3000), 'check', 'ok', 100, timestamptz '2002-01-01' + (i % 60) * interval '1 day'
      FROM generate_series(1, 10000) i`)
    await t.db.execute(sql`ANALYZE`)

    const started = performance.now()
    const res = await asAdmin('/admin/analytics?from=2002-01-01&to=2002-03-01')
    const elapsed = performance.now() - started
    expect(res.statusCode, res.body).toBe(200)
    expect(res.json().totals).toMatchObject({ activeUsers: 3000, focusSessions: 30000, aiRequests: 10000 })
    expect(elapsed).toBeLessThan(2000)
  })
})

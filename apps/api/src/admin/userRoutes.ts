import { and, count, desc, eq, gt, gte, ilike, like, or, sql, type SQL } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { entitlementsSchema } from '@ekagram/contract'
import { z } from 'zod'
import { deletionDue, scheduleDeletion } from '../account/deletion'
import { CODE_PREFIX } from '../auth/desktopSignIn'
import { currentUser } from '../auth/plugin'
import type { Db, Tx } from '../db/client'
import {
  adminAuditLog,
  entitlements,
  sessions,
  syncDevices,
  userActivityDays,
  users,
  verifications
} from '../db/schema'
import type { EntitlementService } from '../entitlements/service'
import { AppError, notFound } from '../errors'
import { audit } from './audit'
import { userParams } from './params'
import { requireStepUp } from './stepUp'

const userSummarySchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  role: z.string(),
  suspended: z.boolean(),
  plan: z.string(),
  createdAt: z.string()
})

const userDetailSchema = userSummarySchema.extend({
  emailVerified: z.boolean(),
  suspendReason: z.string().nullable(),
  /** When the account is due to be erased (it or an admin asked), or null. */
  deletionScheduledFor: z.string().nullable(),
  /** Days it was used in the last 30. */
  activeDaysLast30: z.number(),
  lastActiveDay: z.string().nullable(),
  entitlements: entitlementsSchema,
  signIns: z.array(
    z.object({
      id: z.string(),
      userAgent: z.string().nullable(),
      createdAt: z.string(),
      lastActiveAt: z.string(),
      lastSyncedAt: z.string().nullable()
    })
  ),
  recentAudit: z.array(z.object({ id: z.number(), at: z.string(), action: z.string(), actorId: z.string().nullable() }))
})

/** A page cursor: the last account's creation time, then its id (the time is everything before the
 *  first "|", so an id may contain one). */
const cursorFor = (user: { createdAt: Date; id: string }) => `${user.createdAt.toISOString()}|${user.id}`
const parseCursor = (cursor: string): { at: Date; id: string } | null => {
  const split = cursor.indexOf('|')
  if (split < 0) return null
  const at = new Date(cursor.slice(0, split))
  const id = cursor.slice(split + 1)
  return Number.isNaN(at.getTime()) || !id ? null : { at, id }
}

/** The `LIKE` pattern for text anywhere in a value, with the user's own wildcards taken literally. */
const containing = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`

/**
 * Support and moderation (#157): find an account, see it, and act on it. Every action needs a
 * recent step-up and is written to the audit log; an admin can't act on their own account or another
 * admin's this way (that's a role change, done deliberately elsewhere).
 */
export const adminUserRoutes: FastifyPluginAsyncZod<{
  db: Db
  entitlements: Pick<EntitlementService, 'describe'>
}> = async (app, { db, entitlements: service }) => {
  app.addHook('onRequest', app.requireAdmin)
  const stepUp = requireStepUp(db)

  app.get(
    '/admin/users',
    {
      schema: {
        tags: ['admin'],
        querystring: z.object({
          q: z.string().trim().max(200).optional(),
          /** The previous page's nextCursor (newest first). */
          before: z.string().max(300).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(25)
        }),
        response: { 200: z.object({ users: z.array(userSummarySchema), nextCursor: z.string().nullable() }) }
      }
    },
    async (request) => {
      const { q, before, limit } = request.query
      const where: SQL[] = []
      if (q) where.push(or(ilike(users.email, containing(q)), ilike(users.name, containing(q)), eq(users.id, q))!)
      if (before) {
        const cursor = parseCursor(before)
        if (!cursor) throw new AppError(400, 'bad_request', 'That page cursor isn’t one this API gave')
        // By time, then id: accounts created in the same instant are neither skipped nor repeated.
        where.push(sql`(${users.createdAt}, ${users.id}) < (${cursor.at}, ${cursor.id})`)
      }
      const rows = await db
        .select({ user: users, plan: entitlements.plan })
        .from(users)
        .leftJoin(entitlements, eq(entitlements.userId, users.id))
        .where(where.length ? and(...where) : undefined)
        .orderBy(desc(users.createdAt), desc(users.id))
        .limit(limit + 1)
      const page = rows.slice(0, limit)
      return {
        users: page.map(({ user, plan }) => ({
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          suspended: user.banned,
          plan: plan ?? 'free',
          createdAt: user.createdAt.toISOString()
        })),
        nextCursor: rows.length > limit ? cursorFor(page[page.length - 1]!.user) : null
      }
    }
  )

  app.get(
    '/admin/users/:id',
    { schema: { tags: ['admin'], params: userParams, response: { 200: userDetailSchema } } },
    async (request) => {
      const { id } = request.params
      const [row] = await db
        .select({ user: users, plan: entitlements.plan })
        .from(users)
        .leftJoin(entitlements, eq(entitlements.userId, users.id))
        .where(eq(users.id, id))
      if (!row) throw notFound('Account not found')
      const since = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10)
      const now = new Date()
      const [described, [recentDays], [lastActive], signIns, recent] = await Promise.all([
        service.describe(db, id),
        db
          .select({ days: count() })
          .from(userActivityDays)
          .where(and(eq(userActivityDays.userId, id), gte(userActivityDays.day, since))),
        db
          .select({ day: sql<string | null>`max(${userActivityDays.day})::text` })
          .from(userActivityDays)
          .where(eq(userActivityDays.userId, id)),
        // Sign-ins that still work (an expired one is gone, whether or not its row is).
        db
          .select({ session: sessions, lastSyncedAt: syncDevices.lastSyncedAt })
          .from(sessions)
          .leftJoin(syncDevices, eq(syncDevices.sessionId, sessions.id))
          .where(and(eq(sessions.userId, id), gt(sessions.expiresAt, now)))
          .orderBy(desc(sessions.updatedAt)),
        db
          .select()
          .from(adminAuditLog)
          .where(eq(adminAuditLog.subjectUserId, id))
          .orderBy(desc(adminAuditLog.id))
          .limit(10)
      ])
      const { user } = row
      return {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        suspended: user.banned,
        plan: row.plan ?? 'free',
        createdAt: user.createdAt.toISOString(),
        emailVerified: user.emailVerified,
        suspendReason: user.banReason,
        deletionScheduledFor: user.deletionRequestedAt ? deletionDue(user.deletionRequestedAt).toISOString() : null,
        activeDaysLast30: recentDays?.days ?? 0,
        lastActiveDay: lastActive?.day ?? null,
        entitlements: described,
        signIns: signIns.map(({ session, lastSyncedAt }) => ({
          id: session.id,
          userAgent: session.userAgent ?? null,
          createdAt: session.createdAt.toISOString(),
          lastActiveAt: session.updatedAt.toISOString(),
          lastSyncedAt: lastSyncedAt?.toISOString() ?? null
        })),
        recentAudit: recent.map((e) => ({
          id: e.id,
          at: e.createdAt.toISOString(),
          action: e.action,
          actorId: e.actorId
        }))
      }
    }
  )

  /**
   * The account an action is on, locked for the action's transaction (a concurrent action waits, so
   * each audit entry's "before" is what it really replaced). It must exist, and not be the admin's
   * own or another admin's.
   */
  async function actionable(tx: Tx, id: string, actorId: string) {
    const [user] = await tx.select().from(users).where(eq(users.id, id)).for('update')
    if (!user) throw notFound('Account not found')
    if (user.id === actorId) throw new AppError(403, 'forbidden', 'Not on your own account')
    if (user.role === 'admin') throw new AppError(403, 'forbidden', 'Not on another admin’s account')
    return user
  }

  const action = { tags: ['admin'], params: userParams, response: { 200: z.object({ ok: z.literal(true) }) } }

  /** Suspends an account: it can't sign in, and every device is signed out now (live streams too). */
  app.post(
    '/admin/users/:id/suspend',
    {
      onRequest: stepUp,
      schema: { ...action, body: z.object({ reason: z.string().trim().min(1).max(500) }) }
    },
    async (request) => {
      const actor = currentUser(request).id
      await db.transaction(async (tx) => {
        const user = await actionable(tx, request.params.id, actor)
        await tx
          .update(users)
          .set({ banned: true, banReason: request.body.reason, banExpires: null, updatedAt: new Date() })
          .where(eq(users.id, user.id))
        await tx.delete(sessions).where(eq(sessions.userId, user.id))
        // And any desktop sign-in still to be exchanged (the exchange refuses a suspended account too).
        await tx
          .delete(verifications)
          .where(and(like(verifications.identifier, `${CODE_PREFIX}%`), eq(verifications.value, user.id)))
        await audit(
          tx,
          actor,
          'user.suspend',
          `user:${user.id}`,
          { suspended: user.banned, reason: user.banReason },
          { suspended: true, reason: request.body.reason }
        )
      })
      return { ok: true as const }
    }
  )

  app.post('/admin/users/:id/restore', { onRequest: stepUp, schema: action }, async (request) => {
    const actor = currentUser(request).id
    await db.transaction(async (tx) => {
      const user = await actionable(tx, request.params.id, actor)
      await tx
        .update(users)
        .set({ banned: false, banReason: null, banExpires: null, updatedAt: new Date() })
        .where(eq(users.id, user.id))
      await audit(
        tx,
        actor,
        'user.restore',
        `user:${user.id}`,
        { suspended: user.banned, reason: user.banReason },
        { suspended: false }
      )
    })
    return { ok: true as const }
  })

  /** Signs the account out everywhere (a lost device, say): every session ends, live streams too. */
  app.post('/admin/users/:id/sign-out', { onRequest: stepUp, schema: action }, async (request) => {
    const actor = currentUser(request).id
    await db.transaction(async (tx) => {
      const user = await actionable(tx, request.params.id, actor)
      const ended = await tx.delete(sessions).where(eq(sessions.userId, user.id)).returning({ id: sessions.id })
      await audit(tx, actor, 'user.sign_out', `user:${user.id}`, { sessions: ended.length }, { sessions: 0 })
    })
    return { ok: true as const }
  })

  /**
   * Schedules the account's erasure (GDPR), as the person can themselves: the same grace period, then
   * the same purge (account/deletion.ts). Asking again keeps the first date.
   */
  app.post(
    '/admin/users/:id/deletion',
    {
      onRequest: stepUp,
      schema: { ...action, response: { 200: z.object({ deletionScheduledFor: z.string() }) } }
    },
    async (request) => {
      const actor = currentUser(request).id
      const requestedAt = await db.transaction(async (tx) => {
        const user = await actionable(tx, request.params.id, actor)
        const at = (await scheduleDeletion(tx, user.id))!
        await audit(
          tx,
          actor,
          'user.deletion_scheduled',
          `user:${user.id}`,
          { deletionRequestedAt: user.deletionRequestedAt?.toISOString() ?? null },
          { deletionRequestedAt: at.toISOString(), deletionDue: deletionDue(at).toISOString() }
        )
        return at
      })
      return { deletionScheduledFor: deletionDue(requestedAt).toISOString() }
    }
  )
}

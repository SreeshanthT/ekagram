import { and, desc, eq, gte, like, lt, type SQL } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import type { Db } from '../db/client'
import { adminAuditLog, users } from '../db/schema'
import { AppError } from '../errors'
import { analytics } from './analytics'

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date (YYYY-MM-DD)')

const auditQuerySchema = z.object({
  /** The acting admin's account id. */
  actor: z.string().max(200).optional(),
  /** An action, or a prefix of one ending in "." (e.g. "admin." or "user.suspend"). */
  action: z.string().max(100).optional(),
  /** The account the entries are about. */
  subject: z.string().max(200).optional(),
  from: isoDay.optional(),
  to: isoDay.optional(),
  /** The last id of the previous page: entries before it (newest first). */
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50)
})

const auditEntrySchema = z.object({
  id: z.number(),
  at: z.string(),
  actor: z.object({ id: z.string(), email: z.string() }).nullable(),
  action: z.string(),
  target: z.string(),
  subjectUserId: z.string().nullable(),
  before: z.unknown(),
  after: z.unknown()
})

const analyticsDaySchema = z.object({
  day: z.string(),
  activeUsers: z.number(),
  signUps: z.number(),
  focusSessions: z.number(),
  focusMinutes: z.number(),
  aiRequests: z.number(),
  aiCostMicros: z.number()
})

const analyticsSchema = z.object({
  from: z.string(),
  to: z.string(),
  days: z.array(analyticsDaySchema),
  totals: z.object({
    activeUsers: z.number(),
    monthlyActiveUsers: z.number(),
    signUps: z.number(),
    focusSessions: z.number(),
    focusMinutes: z.number(),
    aiRequests: z.number(),
    aiCostMicros: z.number(),
    proStarts: z.record(z.string(), z.number())
  })
})

const MAX_RANGE_DAYS = 366
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000)

/**
 * What admins did, and how the product is used (#161). The audit log is read-only here (no route
 * edits or deletes an entry, and the database refuses updates); analytics are aggregates by day.
 */
export const adminInsightRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.addHook('onRequest', app.requireAdmin)

  app.get(
    '/admin/audit',
    {
      schema: {
        tags: ['admin'],
        querystring: auditQuerySchema,
        response: { 200: z.object({ entries: z.array(auditEntrySchema), nextCursor: z.number().nullable() }) }
      }
    },
    async (request) => {
      const q = request.query
      const where: SQL[] = []
      if (q.actor) where.push(eq(adminAuditLog.actorId, q.actor))
      if (q.action) {
        // "user." matches every user action; anything else is exact. The pattern's own wildcards are
        // escaped, so only that prefix rule applies.
        if (q.action.endsWith('.')) where.push(like(adminAuditLog.action, `${q.action.replace(/[\\%_]/g, '\\$&')}%`))
        else where.push(eq(adminAuditLog.action, q.action))
      }
      if (q.subject) where.push(eq(adminAuditLog.subjectUserId, q.subject))
      if (q.from) where.push(gte(adminAuditLog.createdAt, new Date(`${q.from}T00:00:00Z`)))
      if (q.to) where.push(lt(adminAuditLog.createdAt, nextDay(q.to)))
      if (q.before) where.push(lt(adminAuditLog.id, q.before))
      const rows = await db
        .select({ entry: adminAuditLog, actorEmail: users.email })
        .from(adminAuditLog)
        .leftJoin(users, eq(users.id, adminAuditLog.actorId))
        .where(where.length ? and(...where) : undefined)
        .orderBy(desc(adminAuditLog.id))
        .limit(q.limit + 1)
      const page = rows.slice(0, q.limit)
      return {
        entries: page.map(({ entry, actorEmail }) => ({
          id: entry.id,
          at: entry.createdAt.toISOString(),
          actor: entry.actorId ? { id: entry.actorId, email: actorEmail ?? '' } : null,
          action: entry.action,
          target: entry.target,
          subjectUserId: entry.subjectUserId,
          before: entry.before,
          after: entry.after
        })),
        nextCursor: rows.length > q.limit ? page[page.length - 1]!.entry.id : null
      }
    }
  )

  app.get(
    '/admin/analytics',
    {
      schema: {
        tags: ['admin'],
        querystring: z.object({ from: isoDay, to: isoDay }),
        response: { 200: analyticsSchema }
      }
    },
    async (request) => {
      const { from, to } = request.query
      const span = (Date.parse(to) - Date.parse(from)) / 86_400_000
      if (Number.isNaN(span) || span < 0) throw new AppError(400, 'bad_request', '`to` must be on or after `from`')
      if (span >= MAX_RANGE_DAYS) throw new AppError(400, 'bad_request', `At most ${MAX_RANGE_DAYS} days at a time`)
      return analytics(db, from, to)
    }
  )
}

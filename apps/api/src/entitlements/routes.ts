import {
  compEntitlementSchema,
  entitlementsSchema,
  isValidLimitValue,
  LIMIT_CATALOG,
  LIMIT_KEYS,
  limitKeySchema,
  limitOverrideSchema,
  planLimitEntrySchema,
  planLimitsPatchSchema,
  planSchema,
  type LimitKey
} from '@ekagram/contract'
import { and, eq } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { currentUser } from '../auth/plugin'
import { excluded, type Db, type Tx } from '../db/client'
import { adminAuditLog, entitlements, limitOverrides, planLimits, users } from '../db/schema'
import { AppError, notFound } from '../errors'
import { RequestValidationError } from '../validation'
import { hasPro, type EntitlementService } from './service'

interface Options {
  db: Db
  entitlements: EntitlementService
}

/** GET /me/entitlements: the signed-in account's plan, limits and use of them. */
export const meEntitlementRoutes: FastifyPluginAsyncZod<Options> = async (app, { db, entitlements: service }) => {
  app.addHook('onRequest', app.requireUser)

  app.get(
    '/me/entitlements',
    { schema: { tags: ['account'], response: { 200: entitlementsSchema } } },
    async (request) => service.describe(db, currentUser(request).id)
  )
}

const userParams = z.object({ id: z.string().min(1).max(200) })
const userLimitParams = userParams.extend({ key: limitKeySchema })
const planListSchema = z.object({ limits: z.array(planLimitEntrySchema) })

/** Records an admin change. Targets are `plan:<plan>` or `user:<id>[:<key>]`; entries about an account
 *  are tied to it, so they're erased with it. */
async function audit(tx: Tx, actorId: string, action: string, target: string, before: unknown, after: unknown) {
  const subjectUserId = target.startsWith('user:') ? target.split(':')[1] : null
  await tx
    .insert(adminAuditLog)
    .values({ actorId, action, target, subjectUserId, before: before ?? null, after: after ?? null })
}

async function requireAccount(tx: Db | Tx, userId: string) {
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId))
  if (!user) throw notFound('Account not found')
}

/**
 * Admin control of plans and limits (#119): each plan's values, and per-account Pro grants and
 * limit exceptions. Every change is written to the audit log with what it replaced.
 */
export const adminEntitlementRoutes: FastifyPluginAsyncZod<Options> = async (app, { db, entitlements: service }) => {
  app.addHook('onRequest', app.requireAdmin)

  const planList = async () => {
    const values = await service.planValues(db)
    return {
      limits: LIMIT_KEYS.map((key) => ({
        key,
        kind: LIMIT_CATALOG[key].kind,
        enforced: LIMIT_CATALOG[key].enforced,
        description: LIMIT_CATALOG[key].description,
        defaults: { ...LIMIT_CATALOG[key].defaults },
        values: { free: values.free[key], pro: values.pro[key] }
      }))
    }
  }

  app.get('/admin/plans', { schema: { tags: ['admin'], response: { 200: planListSchema } } }, planList)

  /** Changes some of a plan's limits; keys left out keep their values. */
  app.patch(
    '/admin/plans/:plan/limits',
    {
      schema: {
        tags: ['admin'],
        params: z.object({ plan: planSchema }),
        body: planLimitsPatchSchema,
        response: { 200: planListSchema }
      }
    },
    async (request) => {
      const { plan } = request.params
      const patch = request.body as Partial<Record<LimitKey, unknown>>
      const keys = Object.keys(patch) as LimitKey[]
      if (keys.length > 0) {
        const actorId = currentUser(request).id
        await db.transaction(async (tx) => {
          service.invalidate()
          const before = await service.planValues(tx)
          const at = new Date()
          await tx
            .insert(planLimits)
            .values(keys.map((key) => ({ plan, key, value: patch[key] as never, updatedAt: at, updatedBy: actorId })))
            .onConflictDoUpdate({
              target: [planLimits.plan, planLimits.key],
              set: { value: excluded('value'), updatedAt: at, updatedBy: actorId }
            })
          await audit(
            tx,
            actorId,
            'plan.limits.update',
            `plan:${plan}`,
            Object.fromEntries(keys.map((key) => [key, before[plan][key]])),
            patch
          )
        })
        service.invalidate()
      }
      return planList()
    }
  )

  app.get(
    '/admin/users/:id/entitlements',
    { schema: { tags: ['admin'], params: userParams, response: { 200: entitlementsSchema } } },
    async (request) => {
      await requireAccount(db, request.params.id)
      return service.describe(db, request.params.id)
    }
  )

  /** Grants Pro without payment. Refused while the account pays for Pro: that's the payment's to manage. */
  app.put(
    '/admin/users/:id/entitlement',
    {
      schema: {
        tags: ['admin'],
        params: userParams,
        body: compEntitlementSchema,
        response: { 200: entitlementsSchema }
      }
    },
    async (request) => {
      const userId = request.params.id
      const periodEnd = request.body.periodEnd ? new Date(request.body.periodEnd) : null
      await db.transaction(async (tx) => {
        await requireAccount(tx, userId)
        const [existing] = await tx.select().from(entitlements).where(eq(entitlements.userId, userId)).for('update')
        if (existing && existing.source !== 'comp' && hasPro(existing, new Date())) {
          throw new AppError(409, 'conflict', 'This account has a paid subscription')
        }
        const at = new Date()
        const row = { plan: 'pro', source: 'comp', status: 'active', periodEnd, updatedAt: at }
        await tx
          .insert(entitlements)
          .values({ userId, ...row, createdAt: at })
          .onConflictDoUpdate({ target: entitlements.userId, set: row })
        await audit(tx, currentUser(request).id, 'entitlement.grant', `user:${userId}`, existing ?? null, row)
      })
      return service.describe(db, userId)
    }
  )

  /** Ends a granted Pro (not a paid one). */
  app.delete(
    '/admin/users/:id/entitlement',
    { schema: { tags: ['admin'], params: userParams, response: { 204: z.null() } } },
    async (request, reply) => {
      const userId = request.params.id
      await db.transaction(async (tx) => {
        const [existing] = await tx.select().from(entitlements).where(eq(entitlements.userId, userId)).for('update')
        if (!existing) throw notFound('This account has no Pro to remove')
        if (existing.source !== 'comp') throw new AppError(409, 'conflict', 'This account has a paid subscription')
        await tx.delete(entitlements).where(eq(entitlements.userId, userId))
        await audit(tx, currentUser(request).id, 'entitlement.revoke', `user:${userId}`, existing, null)
      })
      return reply.status(204).send(null)
    }
  )

  /** Sets one limit for one account, overriding its plan's. */
  app.put(
    '/admin/users/:id/limits/:key',
    {
      schema: {
        tags: ['admin'],
        params: userLimitParams,
        body: limitOverrideSchema,
        response: { 200: entitlementsSchema }
      }
    },
    async (request) => {
      const { id: userId, key } = request.params
      const { value, reason, expiresAt } = request.body
      if (!isValidLimitValue(key, value)) {
        throw new RequestValidationError('body', [
          {
            code: 'custom',
            path: ['value'],
            message: LIMIT_CATALOG[key].kind === 'flag' ? 'Expected true or false' : 'Expected a count or null',
            input: value
          }
        ])
      }
      const actorId = currentUser(request).id
      await db.transaction(async (tx) => {
        await requireAccount(tx, userId)
        const where = and(eq(limitOverrides.userId, userId), eq(limitOverrides.key, key))
        const [existing] = await tx.select().from(limitOverrides).where(where).for('update')
        const row = {
          value: value as never,
          reason,
          expiresAt: expiresAt ? new Date(expiresAt) : null,
          createdAt: new Date(),
          createdBy: actorId
        }
        await tx
          .insert(limitOverrides)
          .values({ userId, key, ...row })
          .onConflictDoUpdate({ target: [limitOverrides.userId, limitOverrides.key], set: row })
        await audit(tx, actorId, 'limit.override.set', `user:${userId}:${key}`, existing ?? null, {
          value,
          reason,
          expiresAt
        })
      })
      return service.describe(db, userId)
    }
  )

  app.delete(
    '/admin/users/:id/limits/:key',
    { schema: { tags: ['admin'], params: userLimitParams, response: { 204: z.null() } } },
    async (request, reply) => {
      const { id: userId, key } = request.params
      await db.transaction(async (tx) => {
        const [removed] = await tx
          .delete(limitOverrides)
          .where(and(eq(limitOverrides.userId, userId), eq(limitOverrides.key, key)))
          .returning()
        if (!removed) throw notFound('No such limit override')
        await audit(tx, currentUser(request).id, 'limit.override.remove', `user:${userId}:${key}`, removed, null)
      })
      return reply.status(204).send(null)
    }
  )
}

import { verifyPassword } from 'better-auth/crypto'
import { and, eq } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { currentUser } from '../auth/plugin'
import { excluded, type Db } from '../db/client'
import { accounts, adminStepUps } from '../db/schema'
import { AppError } from '../errors'
import { audit } from './audit'
import { stepUpUntil } from './stepUp'

const adminMeSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  /** Until when sensitive changes are allowed without confirming the password again, or null. */
  stepUpUntil: z.string().nullable()
})

/**
 * The admin dashboard's own routes (#153): who's signed in, and step-up re-authentication. Every
 * /admin route needs the admin role (requireAdmin); sensitive ones also a recent step-up
 * (requireStepUp).
 */
export const adminRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.addHook('onRequest', app.requireAdmin)

  app.get('/admin/me', { schema: { tags: ['admin'], response: { 200: adminMeSchema } } }, async (request) => {
    const user = currentUser(request)
    const until = await stepUpUntil(db, request.sessionId!)
    return { id: user.id, email: user.email, name: user.name, stepUpUntil: until?.toISOString() ?? null }
  })

  /** Confirms the admin's password, allowing sensitive changes for STEP_UP_WINDOW_MS. */
  app.post(
    '/admin/step-up',
    {
      // Password guesses: the sign-in budget, not the general write one.
      config: { rateLimitBudget: 'auth' },
      schema: {
        tags: ['admin'],
        body: z.object({ password: z.string().min(1).max(256) }),
        response: { 200: z.object({ stepUpUntil: z.string() }) }
      }
    },
    async (request) => {
      const user = currentUser(request)
      // Acting as someone else (support) never steps up: that's the admin's own password to give.
      if (request.impersonatedBy) throw new AppError(403, 'forbidden', 'Not while acting as another user')
      const [credential] = await db
        .select({ hash: accounts.password })
        .from(accounts)
        .where(and(eq(accounts.userId, user.id), eq(accounts.providerId, 'credential')))
      const ok =
        !!credential?.hash && (await verifyPassword({ hash: credential.hash, password: request.body.password }))
      if (!ok) {
        await audit(db, user.id, 'admin.step_up_failed', `user:${user.id}`)
        throw new AppError(403, 'forbidden', 'That password isn’t right')
      }
      const at = new Date()
      await db.transaction(async (tx) => {
        await tx
          .insert(adminStepUps)
          .values({ sessionId: request.sessionId!, at })
          .onConflictDoUpdate({ target: adminStepUps.sessionId, set: { at: excluded('at') } })
        await audit(tx, user.id, 'admin.step_up', `user:${user.id}`)
      })
      return { stepUpUntil: (await stepUpUntil(db, request.sessionId!, at))!.toISOString() }
    }
  )
}

import {
  accountDeletionSchema,
  accountExportSchema,
  accountSchema,
  deviceSessionSchema,
  idParamsSchema,
  type Account,
  type UserRole
} from '@ekagram/contract'
import { and, asc, eq, isNull } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { currentUser } from '../auth/plugin'
import type { Db } from '../db/client'
import { focusSessionFromRow, projectFromRow, savedFilterFromRow, taskFromRow } from '../db/mappers'
import { focusSessions, projects, savedFilters, sessions, tasks, users } from '../db/schema'
import { notFound } from '../errors'
import { effectiveSettings } from '../resources/settings'
import { deletionDue } from './deletion'

// The signed-in user's own account (#122): who they are, a full export of their data, the devices
// signed in to it, and deleting it. Everything is scoped to the session's user; there are no ids
// from the client except a session to revoke, which must be one of theirs.

async function loadAccount(db: Db, userId: string): Promise<Account> {
  const [user] = await db.select().from(users).where(eq(users.id, userId))
  if (!user) throw notFound('Account not found')
  // Better Auth types role as a free string; anything that isn't exactly "admin" is a regular user.
  const role: UserRole = user.role === 'admin' ? 'admin' : 'user'
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    emailVerified: user.emailVerified,
    image: user.image ?? null,
    role,
    createdAt: user.createdAt.toISOString(),
    deletionScheduledFor: user.deletionRequestedAt ? deletionDue(user.deletionRequestedAt).toISOString() : null
  }
}

export const accountRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  // onRequest, not preHandler: reject anonymous requests before their body is parsed or validated.
  app.addHook('onRequest', app.requireUser)

  app.get('/me', { schema: { tags: ['account'], response: { 200: accountSchema } } }, async (request) =>
    loadAccount(db, currentUser(request).id)
  )

  /** Every live record and the effective settings, as one JSON document (GDPR data portability). */
  app.get(
    '/me/export',
    { schema: { tags: ['account'], response: { 200: accountExportSchema } } },
    async (request, reply) => {
      const userId = currentUser(request).id
      const live = <T extends typeof tasks | typeof projects | typeof focusSessions | typeof savedFilters>(table: T) =>
        and(eq(table.userId, userId), isNull(table.deletedAt))
      const [account, taskRows, projectRows, sessionRows, filterRows, settings] = await Promise.all([
        loadAccount(db, userId),
        db.select().from(tasks).where(live(tasks)).orderBy(asc(tasks.createdAt)),
        db.select().from(projects).where(live(projects)).orderBy(asc(projects.createdAt)),
        db.select().from(focusSessions).where(live(focusSessions)).orderBy(asc(focusSessions.startedAt)),
        db.select().from(savedFilters).where(live(savedFilters)).orderBy(asc(savedFilters.createdAt)),
        effectiveSettings(db, userId)
      ])
      const exportedAt = new Date().toISOString()
      reply.header('content-disposition', `attachment; filename="ekagram-export-${exportedAt.slice(0, 10)}.json"`)
      return {
        format: 'ekagram-export' as const,
        version: 1 as const,
        exportedAt,
        account,
        tasks: taskRows.map(taskFromRow),
        projects: projectRows.map(projectFromRow),
        focusSessions: sessionRows.map(focusSessionFromRow),
        savedFilters: filterRows.map(savedFilterFromRow),
        settings
      }
    }
  )

  app.get(
    '/me/sessions',
    { schema: { tags: ['account'], response: { 200: z.array(deviceSessionSchema) } } },
    async (request) => {
      const rows = await db
        .select()
        .from(sessions)
        .where(eq(sessions.userId, currentUser(request).id))
        .orderBy(asc(sessions.createdAt))
      const now = Date.now()
      return rows
        .filter((row) => row.expiresAt.getTime() > now)
        .map((row) => ({
          id: row.id,
          createdAt: row.createdAt.toISOString(),
          lastActiveAt: row.updatedAt.toISOString(),
          expiresAt: row.expiresAt.toISOString(),
          userAgent: row.userAgent ?? null,
          current: row.id === request.sessionId
        }))
    }
  )

  /** Signs a device out. Revoking the current session signs this client out. */
  app.delete(
    '/me/sessions/:id',
    { schema: { tags: ['account'], params: idParamsSchema, response: { 204: z.null() } } },
    async (request, reply) => {
      const [revoked] = await db
        .delete(sessions)
        .where(and(eq(sessions.id, request.params.id), eq(sessions.userId, currentUser(request).id)))
        .returning({ id: sessions.id })
      if (!revoked) throw notFound('Session not found')
      return reply.status(204).send(null)
    }
  )

  /** Schedules the account for deletion after the grace period; cancel with DELETE /me/deletion. */
  app.post(
    '/me/deletion',
    { schema: { tags: ['account'], response: { 200: accountDeletionSchema } } },
    async (request) => {
      const userId = currentUser(request).id
      const [user] = await db.select({ requestedAt: users.deletionRequestedAt }).from(users).where(eq(users.id, userId))
      // Asking again keeps the original date: it can't be used to postpone the deletion.
      const requestedAt = user?.requestedAt ?? new Date()
      if (!user?.requestedAt) {
        await db.update(users).set({ deletionRequestedAt: requestedAt }).where(eq(users.id, userId))
      }
      return { deletionScheduledFor: deletionDue(requestedAt).toISOString() }
    }
  )

  app.delete('/me/deletion', { schema: { tags: ['account'], response: { 204: z.null() } } }, async (request, reply) => {
    await db
      .update(users)
      .set({ deletionRequestedAt: null })
      .where(eq(users.id, currentUser(request).id))
    return reply.status(204).send(null)
  })
}

import {
  accountDeletionSchema,
  accountExportSchema,
  accountSchema,
  deviceSessionSchema,
  idParamsSchema,
  type Account,
  type AccountExport,
  type DeletableSyncEntity,
  type UserRole
} from '@ekagram/contract'
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { currentUser } from '../auth/plugin'
import type { Db, Tx } from '../db/client'
import { aiChatMessages, devices, sessions, syncDevices, users } from '../db/schema'
import { AppError, notFound } from '../errors'
import { effectiveSettings } from '../resources/settings'
import { RECORD_ENTITIES } from '../sync/registry'
import { deletionDue } from './deletion'

// The signed-in user's own account (#122): who they are, a full export of their data, the devices
// signed in to it, and deleting it. Everything is scoped to the session's user; the only id taken
// from the client is a session to revoke, which must be one of theirs.

/** Where each synced entity goes in the export. Typed over every syncable entity, so adding one to
 *  the sync registry doesn't compile until the export includes it too. */
const EXPORT_KEYS = {
  task: 'tasks',
  project: 'projects',
  focusSession: 'focusSessions',
  savedFilter: 'savedFilters',
  note: 'notes',
  event: 'events'
} as const satisfies Record<DeletableSyncEntity, keyof AccountExport>

async function loadAccount(db: Db | Tx, userId: string): Promise<Account> {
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

  /** Everything the account holds, as one JSON document (GDPR data portability). */
  app.get(
    '/me/export',
    { schema: { tags: ['account'], response: { 200: accountExportSchema } } },
    async (request, reply) => {
      const userId = currentUser(request).id
      // One snapshot: a sync landing mid-export can't leave a task pointing at a missing project.
      const data = await db.transaction(
        async (tx) => {
          const records = {} as Record<(typeof EXPORT_KEYS)[DeletableSyncEntity], unknown[]>
          for (const entry of Object.values(RECORD_ENTITIES)) {
            const { table } = entry
            const rows = await tx
              .select()
              .from(table)
              .where(and(eq(table.userId, userId), isNull(table.deletedAt)))
              .orderBy(asc(table.updatedAt))
            records[EXPORT_KEYS[entry.entity]] = rows.map((row) => entry.fromRow(row as never))
          }
          const account = await loadAccount(tx, userId)
          const settings = await effectiveSettings(tx, userId)
          const deviceRows = await tx.select().from(devices).where(eq(devices.userId, userId))
          const chatRows = await tx
            .select()
            .from(aiChatMessages)
            .where(eq(aiChatMessages.userId, userId))
            .orderBy(asc(aiChatMessages.createdAt), asc(aiChatMessages.id))
          const sessionRows = await tx
            .select({ session: sessions, lastSyncedAt: syncDevices.lastSyncedAt })
            .from(sessions)
            .leftJoin(syncDevices, eq(syncDevices.sessionId, sessions.id))
            .where(eq(sessions.userId, userId))
            .orderBy(asc(sessions.createdAt))
          return {
            account,
            ...records,
            settings,
            aiConversations: chatRows.map((m) => ({
              subject: { kind: m.subjectKind, id: m.subjectId },
              role: m.role,
              content: m.content,
              createdAt: m.createdAt.toISOString()
            })),
            devices: deviceRows.map((d) => ({
              id: d.id,
              name: d.name,
              platform: d.platform,
              createdAt: d.createdAt.toISOString(),
              lastSeenAt: d.lastSeenAt.toISOString()
            })),
            signIns: sessionRows.map(({ session: s, lastSyncedAt }) => ({
              id: s.id,
              createdAt: s.createdAt.toISOString(),
              lastActiveAt: s.updatedAt.toISOString(),
              // When it last synced (null if it never has): what decides whether it holds a sync place.
              lastSyncedAt: lastSyncedAt?.toISOString() ?? null,
              expiresAt: s.expiresAt.toISOString(),
              userAgent: s.userAgent ?? null,
              ipAddress: s.ipAddress ?? null
            }))
          }
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' }
      )
      const exportedAt = new Date().toISOString()
      reply.header('content-disposition', `attachment; filename="ekagram-export-${exportedAt.slice(0, 10)}.json"`)
      return { format: 'ekagram-export' as const, version: 1 as const, exportedAt, ...data } as AccountExport
    }
  )

  app.get(
    '/me/sessions',
    { schema: { tags: ['account'], response: { 200: z.array(deviceSessionSchema) } } },
    async (request) => {
      const rows = await db
        .select()
        .from(sessions)
        .where(and(eq(sessions.userId, currentUser(request).id), gt(sessions.expiresAt, new Date())))
        .orderBy(asc(sessions.createdAt))
      return rows.map((row) => ({
        id: row.id,
        createdAt: row.createdAt.toISOString(),
        lastActiveAt: row.updatedAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        userAgent: row.userAgent ?? null,
        current: row.id === request.sessionId,
        impersonated: row.impersonatedBy !== null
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
      if (request.impersonatedBy) {
        throw new AppError(403, 'forbidden', "An account can't be deleted while an admin is acting as its user")
      }
      // One statement: asking again keeps the original date (it can't postpone the deletion), and a
      // concurrent cancel can't be overwritten by a stale read.
      const [row] = await db
        .update(users)
        .set({ deletionRequestedAt: sql`COALESCE(${users.deletionRequestedAt}, now())` })
        .where(eq(users.id, currentUser(request).id))
        .returning({ requestedAt: users.deletionRequestedAt })
      if (!row?.requestedAt) throw notFound('Account not found')
      return { deletionScheduledFor: deletionDue(row.requestedAt).toISOString() }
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

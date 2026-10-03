import { randomUUID } from 'node:crypto'
import {
  createFocusSessionSchema,
  focusSessionListQuerySchema,
  focusSessionSchema,
  pageSchema
} from '@ekagram/contract'
import { gte, lt, sql } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { currentUser } from '../auth/plugin'
import type { Db } from '../db/client'
import { focusSessionFromRow } from '../db/mappers'
import { focusSessions, tasks } from '../db/schema'
import { AppError } from '../errors'
import { ownedLive, pageConditions, pageOrder, toPage } from './common'

export const focusSessionRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  // onRequest, not preHandler: reject anonymous requests before their body is parsed or validated.
  app.addHook('onRequest', app.requireUser)

  app.get(
    '/sessions',
    {
      schema: {
        tags: ['sessions'],
        querystring: focusSessionListQuerySchema,
        response: { 200: pageSchema(focusSessionSchema) }
      }
    },
    async (request) => {
      const { query } = request
      const rows = await db
        .select()
        .from(focusSessions)
        .where(
          pageConditions(focusSessions, currentUser(request).id, query, [
            query.from ? gte(focusSessions.startedAt, new Date(query.from)) : undefined,
            query.to ? lt(focusSessions.startedAt, new Date(query.to)) : undefined
          ])
        )
        .orderBy(pageOrder(focusSessions))
        .limit(query.limit + 1)
      return toPage(rows, query.limit, focusSessionFromRow)
    }
  )

  /**
   * Records a completed work session. When it's linked to a live task, that task's
   * completedPomodoros goes up in the same transaction - what the desktop timer does when a work
   * phase ends. A retried create (same id) changes nothing.
   */
  app.post(
    '/sessions',
    {
      schema: {
        tags: ['sessions'],
        body: createFocusSessionSchema,
        response: { 200: focusSessionSchema, 201: focusSessionSchema }
      }
    },
    async (request, reply) => {
      const userId = currentUser(request).id
      const { id = randomUUID(), taskId, eventId = null, startedAt, durationSeconds } = request.body
      const result = await db.transaction(async (tx) => {
        const now = new Date()
        const [inserted] = await tx
          .insert(focusSessions)
          .values({ userId, id, taskId, eventId, startedAt: new Date(startedAt), durationSeconds, updatedAt: now })
          .onConflictDoNothing()
          .returning()
        if (!inserted) {
          const [existing] = await tx
            .select()
            .from(focusSessions)
            .where(ownedLive(focusSessions, userId, id))
          if (!existing) throw new AppError(409, 'conflict', 'A deleted session already uses this id')
          return { row: existing, created: false }
        }
        if (taskId) {
          await tx
            .update(tasks)
            .set({ completedPomodoros: sql`${tasks.completedPomodoros} + 1`, updatedAt: now })
            .where(ownedLive(tasks, userId, taskId))
        }
        return { row: inserted, created: true }
      })
      return reply.status(result.created ? 201 : 200).send(focusSessionFromRow(result.row))
    }
  )
}

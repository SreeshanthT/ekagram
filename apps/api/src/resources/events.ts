import { randomUUID } from 'node:crypto'
import {
  createEventSchema,
  eventFromNew,
  eventSchema,
  EVENT_FIELDS,
  eventUpdateSchema,
  idParamsSchema,
  listQuerySchema,
  pageSchema,
  type CalendarEvent
} from '@ekagram/contract'
import { and, eq, isNull } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { currentUser } from '../auth/plugin'
import { eventFromRow, eventToRow } from '../db/mappers'
import { events } from '../db/schema'
import { AppError, notFound } from '../errors'
import { ownedLive, pageConditions, pageOrder, toPage, type ResourceOptions } from './common'

/** The rules between an event's fields (zone, times, overrides) hold for every event stored. */
function checked(event: CalendarEvent): CalendarEvent {
  const result = eventSchema.safeParse(event)
  if (!result.success) {
    const details = result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
    throw new AppError(400, 'validation_failed', 'The event is not valid', details)
  }
  return result.data
}

/** Calendar events (#141), for clients that don't sync (sync carries them too). */
export const eventRoutes: FastifyPluginAsyncZod<ResourceOptions> = async (app, { db, entitlements }) => {
  // onRequest, not preHandler: reject anonymous requests before their body is parsed or validated.
  app.addHook('onRequest', app.requireUser)

  app.get(
    '/events',
    { schema: { tags: ['events'], querystring: listQuerySchema, response: { 200: pageSchema(eventSchema) } } },
    async (request) => {
      const { query } = request
      const rows = await db
        .select()
        .from(events)
        .where(pageConditions(events, currentUser(request).id, query))
        .orderBy(pageOrder(events))
        .limit(query.limit + 1)
      return toPage(rows, query.limit, eventFromRow)
    }
  )

  app.get(
    '/events/:id',
    { schema: { tags: ['events'], params: idParamsSchema, response: { 200: eventSchema } } },
    async (request) => {
      const [row] = await db
        .select()
        .from(events)
        .where(ownedLive(events, currentUser(request).id, request.params.id))
      if (!row) throw notFound('Event not found')
      return eventFromRow(row)
    }
  )

  /** Creates an event; retrying with the same client id returns it instead of making another. */
  app.post(
    '/events',
    { schema: { tags: ['events'], body: createEventSchema, response: { 200: eventSchema, 201: eventSchema } } },
    async (request, reply) => {
      const userId = currentUser(request).id
      const id = request.body.id ?? randomUUID()
      const event = checked(eventFromNew(request.body, id, new Date().toISOString()))
      const inserted = await db.transaction(async (tx) => {
        const [row] = await tx.insert(events).values(eventToRow(userId, event)).onConflictDoNothing().returning()
        if (row) await entitlements?.assertWithinLimit(tx, userId, 'event')
        return row
      })
      if (inserted) return reply.status(201).send(eventFromRow(inserted))
      const [existing] = await db
        .select()
        .from(events)
        .where(ownedLive(events, userId, id))
      if (!existing) throw new AppError(409, 'conflict', 'A deleted event already uses this id')
      return reply.status(200).send(eventFromRow(existing))
    }
  )

  /** Changes an event; the result must still be a valid event. */
  app.patch(
    '/events/:id',
    { schema: { tags: ['events'], params: idParamsSchema, body: eventUpdateSchema, response: { 200: eventSchema } } },
    async (request) => {
      const userId = currentUser(request).id
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(events)
          .where(ownedLive(events, userId, request.params.id))
          .for('update')
        if (!row) throw notFound('Event not found')
        const current = eventFromRow(row)
        const edited = checked({ ...current, ...request.body })
        // An edit that changes nothing writes nothing: a newer stamp on an unchanged copy could undo
        // another device's edit (last write wins). A real edit is stamped after the stored one, even
        // if that came from a device whose clock runs ahead.
        if (EVENT_FIELDS.every((key) => JSON.stringify(edited[key]) === JSON.stringify(current[key]))) return current
        const stamp = new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1)).toISOString()
        const next = { ...edited, updatedAt: stamp }
        const [saved] = await tx
          .update(events)
          .set({ ...eventToRow(userId, next), createdAt: row.createdAt })
          .where(ownedLive(events, userId, request.params.id))
          .returning()
        return eventFromRow(saved)
      })
    }
  )

  /**
   * Deletes an event, leaving tombstones so the deletion syncs. A series takes its overrides with it;
   * deleting an override removes that occurrence from its series (in exdates), so it doesn't come back.
   */
  app.delete(
    '/events/:id',
    { schema: { tags: ['events'], params: idParamsSchema, response: { 204: z.null() } } },
    async (request, reply) => {
      const userId = currentUser(request).id
      const now = new Date()
      const [row] = await db.transaction(async (tx) => {
        const deleted = await tx
          .update(events)
          .set({ deletedAt: now, updatedAt: now })
          .where(ownedLive(events, userId, request.params.id))
          .returning({ id: events.id })
        if (deleted.length === 0) return deleted
        await tx
          .update(events)
          .set({ deletedAt: now, updatedAt: now })
          .where(
            and(eq(events.userId, userId), eq(events.recurringEventId, request.params.id), isNull(events.deletedAt))
          )
        const [override] = await tx
          .select()
          .from(events)
          .where(and(eq(events.userId, userId), eq(events.id, request.params.id)))
        if (override?.recurringEventId && override.originalStart) {
          const [series] = await tx
            .select()
            .from(events)
            .where(ownedLive(events, userId, override.recurringEventId))
            .for('update')
          if (series && !series.exdates.includes(override.originalStart)) {
            await tx
              .update(events)
              .set({ exdates: [...series.exdates, override.originalStart], updatedAt: now })
              .where(ownedLive(events, userId, series.id))
          }
        }
        return deleted
      })
      if (!row) throw notFound('Event not found')
      return reply.status(204).send(null)
    }
  )
}

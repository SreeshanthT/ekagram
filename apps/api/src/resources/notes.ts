import { randomUUID } from 'node:crypto'
import {
  createNoteSchema,
  idParamsSchema,
  listQuerySchema,
  noteSchema,
  noteUpdateSchema,
  pageSchema,
  type NoteUpdate
} from '@ekagram/contract'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { currentUser } from '../auth/plugin'
import { noteFromRow } from '../db/mappers'
import { notes } from '../db/schema'
import { AppError, notFound } from '../errors'
import { ownedLive, pageConditions, pageOrder, toPage, type ResourceOptions } from './common'

/** Contract field names -> columns; only fields present in the edit are written. */
function updateColumns(update: NoteUpdate): Partial<typeof notes.$inferInsert> {
  const { order, ...rest } = update
  return { ...rest, ...(order !== undefined ? { sortOrder: order } : {}) }
}

/** Notes and sticky notes (#136), for clients that don't sync (sync carries them too). */
export const noteRoutes: FastifyPluginAsyncZod<ResourceOptions> = async (app, { db, entitlements }) => {
  // onRequest, not preHandler: reject anonymous requests before their body is parsed or validated.
  app.addHook('onRequest', app.requireUser)

  app.get(
    '/notes',
    { schema: { tags: ['notes'], querystring: listQuerySchema, response: { 200: pageSchema(noteSchema) } } },
    async (request) => {
      const { query } = request
      const rows = await db
        .select()
        .from(notes)
        .where(pageConditions(notes, currentUser(request).id, query))
        .orderBy(pageOrder(notes))
        .limit(query.limit + 1)
      return toPage(rows, query.limit, noteFromRow)
    }
  )

  app.get(
    '/notes/:id',
    { schema: { tags: ['notes'], params: idParamsSchema, response: { 200: noteSchema } } },
    async (request) => {
      const [row] = await db
        .select()
        .from(notes)
        .where(ownedLive(notes, currentUser(request).id, request.params.id))
      if (!row) throw notFound('Note not found')
      return noteFromRow(row)
    }
  )

  /** Creates a note; retrying with the same client id returns it instead of making another. */
  app.post(
    '/notes',
    { schema: { tags: ['notes'], body: createNoteSchema, response: { 200: noteSchema, 201: noteSchema } } },
    async (request, reply) => {
      const userId = currentUser(request).id
      const input = request.body
      const now = new Date()
      const id = input.id ?? randomUUID()
      const inserted = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(notes)
          .values({
            userId,
            id,
            kind: input.kind,
            title: input.title,
            body: input.body,
            color: input.color ?? null,
            pinned: input.pinned ?? false,
            taskId: input.taskId ?? null,
            eventId: input.eventId ?? null,
            // Same default as the apps: newest last.
            sortOrder: input.order ?? now.getTime(),
            createdAt: now,
            updatedAt: now
          })
          .onConflictDoNothing()
          .returning()
        if (row) await entitlements?.assertWithinLimit(tx, userId, 'note')
        return row
      })
      if (inserted) return reply.status(201).send(noteFromRow(inserted))
      const [existing] = await db
        .select()
        .from(notes)
        .where(ownedLive(notes, userId, id))
      if (!existing) throw new AppError(409, 'conflict', 'A deleted note already uses this id')
      return reply.status(200).send(noteFromRow(existing))
    }
  )

  app.patch(
    '/notes/:id',
    { schema: { tags: ['notes'], params: idParamsSchema, body: noteUpdateSchema, response: { 200: noteSchema } } },
    async (request) => {
      const [row] = await db
        .update(notes)
        .set({ ...updateColumns(request.body), updatedAt: new Date() })
        .where(ownedLive(notes, currentUser(request).id, request.params.id))
        .returning()
      if (!row) throw notFound('Note not found')
      return noteFromRow(row)
    }
  )

  /** Deletes a note, leaving a tombstone so the deletion syncs. */
  app.delete(
    '/notes/:id',
    { schema: { tags: ['notes'], params: idParamsSchema, response: { 204: z.null() } } },
    async (request, reply) => {
      const now = new Date()
      const [row] = await db
        .update(notes)
        .set({ deletedAt: now, updatedAt: now })
        .where(ownedLive(notes, currentUser(request).id, request.params.id))
        .returning({ id: notes.id })
      if (!row) throw notFound('Note not found')
      return reply.status(204).send(null)
    }
  )
}

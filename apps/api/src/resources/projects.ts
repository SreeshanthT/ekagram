import { randomUUID } from 'node:crypto'
import {
  createProjectSchema,
  createSavedFilterSchema,
  idParamsSchema,
  listQuerySchema,
  pageSchema,
  projectSchema,
  savedFilterSchema
} from '@ekagram/contract'
import { and, eq } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { currentUser } from '../auth/plugin'
import { projectFromRow, savedFilterFromRow } from '../db/mappers'
import { events, projects, savedFilters, tasks } from '../db/schema'
import { AppError, notFound } from '../errors'
import { ownedLive, pageConditions, pageOrder, toPage, type ResourceOptions } from './common'

export const projectRoutes: FastifyPluginAsyncZod<ResourceOptions> = async (app, { db, entitlements }) => {
  // onRequest, not preHandler: reject anonymous requests before their body is parsed or validated.
  app.addHook('onRequest', app.requireUser)

  app.get(
    '/projects',
    { schema: { tags: ['projects'], querystring: listQuerySchema, response: { 200: pageSchema(projectSchema) } } },
    async (request) => {
      const { query } = request
      const rows = await db
        .select()
        .from(projects)
        .where(pageConditions(projects, currentUser(request).id, query))
        .orderBy(pageOrder(projects))
        .limit(query.limit + 1)
      return toPage(rows, query.limit, projectFromRow)
    }
  )

  app.post(
    '/projects',
    { schema: { tags: ['projects'], body: createProjectSchema, response: { 200: projectSchema, 201: projectSchema } } },
    async (request, reply) => {
      const userId = currentUser(request).id
      const now = new Date()
      const id = request.body.id ?? randomUUID()
      const inserted = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(projects)
          .values({ userId, id, name: request.body.name, color: request.body.color, createdAt: now, updatedAt: now })
          .onConflictDoNothing()
          .returning()
        if (row) await entitlements?.assertWithinLimit(tx, userId, 'project')
        return row
      })
      if (inserted) return reply.status(201).send(projectFromRow(inserted))
      const [existing] = await db
        .select()
        .from(projects)
        .where(ownedLive(projects, userId, id))
      if (!existing) throw new AppError(409, 'conflict', 'A deleted project already uses this id')
      return reply.status(200).send(projectFromRow(existing))
    }
  )

  // Tombstones the project and unlinks its tasks and events, as the apps do.
  app.delete(
    '/projects/:id',
    { schema: { tags: ['projects'], params: idParamsSchema, response: { 204: z.null() } } },
    async (request, reply) => {
      const userId = currentUser(request).id
      const { id } = request.params
      await db.transaction(async (tx) => {
        const now = new Date()
        const [row] = await tx
          .update(projects)
          .set({ deletedAt: now, updatedAt: now })
          .where(ownedLive(projects, userId, id))
          .returning({ id: projects.id })
        if (!row) throw notFound('Project not found')
        await tx
          .update(tasks)
          .set({ projectId: null, updatedAt: now })
          .where(and(eq(tasks.userId, userId), eq(tasks.projectId, id)))
        await tx
          .update(events)
          .set({ projectId: null, updatedAt: now })
          .where(and(eq(events.userId, userId), eq(events.projectId, id)))
      })
      return reply.status(204).send(null)
    }
  )
}

export const savedFilterRoutes: FastifyPluginAsyncZod<ResourceOptions> = async (app, { db, entitlements }) => {
  // onRequest, not preHandler: reject anonymous requests before their body is parsed or validated.
  app.addHook('onRequest', app.requireUser)

  app.get(
    '/filters',
    { schema: { tags: ['filters'], querystring: listQuerySchema, response: { 200: pageSchema(savedFilterSchema) } } },
    async (request) => {
      const { query } = request
      const rows = await db
        .select()
        .from(savedFilters)
        .where(pageConditions(savedFilters, currentUser(request).id, query))
        .orderBy(pageOrder(savedFilters))
        .limit(query.limit + 1)
      return toPage(rows, query.limit, savedFilterFromRow)
    }
  )

  app.post(
    '/filters',
    {
      schema: {
        tags: ['filters'],
        body: createSavedFilterSchema,
        response: { 200: savedFilterSchema, 201: savedFilterSchema }
      }
    },
    async (request, reply) => {
      const userId = currentUser(request).id
      const now = new Date()
      const id = request.body.id ?? randomUUID()
      const inserted = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(savedFilters)
          .values({ userId, id, name: request.body.name, tags: request.body.tags, createdAt: now, updatedAt: now })
          .onConflictDoNothing()
          .returning()
        if (row) await entitlements?.assertWithinLimit(tx, userId, 'savedFilter')
        return row
      })
      if (inserted) return reply.status(201).send(savedFilterFromRow(inserted))
      const [existing] = await db
        .select()
        .from(savedFilters)
        .where(ownedLive(savedFilters, userId, id))
      if (!existing) throw new AppError(409, 'conflict', 'A deleted filter already uses this id')
      return reply.status(200).send(savedFilterFromRow(existing))
    }
  )

  app.delete(
    '/filters/:id',
    { schema: { tags: ['filters'], params: idParamsSchema, response: { 204: z.null() } } },
    async (request, reply) => {
      const now = new Date()
      const [row] = await db
        .update(savedFilters)
        .set({ deletedAt: now, updatedAt: now })
        .where(ownedLive(savedFilters, currentUser(request).id, request.params.id))
        .returning({ id: savedFilters.id })
      if (!row) throw notFound('Filter not found')
      return reply.status(204).send(null)
    }
  )
}

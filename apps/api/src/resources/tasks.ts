import { randomUUID } from 'node:crypto'
import {
  completeRecurringBodySchema,
  completeRecurringResultSchema,
  createTaskSchema,
  idParamsSchema,
  listQuerySchema,
  pageSchema,
  taskSchema,
  taskUpdateSchema,
  type CreateTask,
  type TaskUpdate
} from '@ekagram/contract'
import { and, eq, isNotNull } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { currentUser } from '../auth/plugin'
import type { Tx } from '../db/client'
import { taskFromRow } from '../db/mappers'
import { tasks } from '../db/schema'
import { AppError, notFound } from '../errors'
import { ownedLive, pageConditions, pageOrder, toPage, type ResourceOptions } from './common'

type TaskRow = typeof tasks.$inferSelect

function newTaskRow(userId: string, input: CreateTask, now: Date): typeof tasks.$inferInsert {
  return {
    userId,
    id: input.id ?? randomUUID(),
    title: input.title,
    notes: input.notes ?? null,
    dueDate: input.dueDate,
    completed: false,
    createdAt: now,
    completedAt: null,
    estimatedPomodoros: input.estimatedPomodoros ?? 1,
    completedPomodoros: 0,
    priority: input.priority ?? false,
    subtasks: input.subtasks ?? [],
    recurrence: input.recurrence ?? null,
    projectId: input.projectId ?? null,
    tags: input.tags ?? [],
    // Same default as the desktop app: newest last within a list.
    sortOrder: now.getTime(),
    updatedAt: now
  }
}

/**
 * Creates the task, or - when a live task with this client id already exists - returns it unchanged,
 * so a retried create is harmless. Reusing the id of a deleted task is a conflict.
 */
async function createTask(
  tx: Tx,
  userId: string,
  input: CreateTask,
  entitlements: ResourceOptions['entitlements']
): Promise<{ row: TaskRow; created: boolean }> {
  const values = newTaskRow(userId, input, new Date())
  const [inserted] = await tx.insert(tasks).values(values).onConflictDoNothing().returning()
  if (inserted) {
    await entitlements?.assertWithinLimit(tx, userId, 'task')
    return { row: inserted, created: true }
  }
  const [existing] = await tx
    .select()
    .from(tasks)
    .where(ownedLive(tasks, userId, values.id))
  if (!existing) throw new AppError(409, 'conflict', 'A deleted task already uses this id')
  return { row: existing, created: false }
}

/** Contract field names -> columns; only fields present in the update are written. */
function updateColumns(update: TaskUpdate): Partial<typeof tasks.$inferInsert> {
  const { order, completedAt, notes, ...rest } = update
  return {
    ...rest,
    ...(order !== undefined ? { sortOrder: order } : {}),
    ...(completedAt !== undefined ? { completedAt: completedAt === null ? null : new Date(completedAt) } : {}),
    ...(notes !== undefined ? { notes } : {})
  }
}

export const taskRoutes: FastifyPluginAsyncZod<ResourceOptions> = async (app, { db, entitlements }) => {
  // onRequest, not preHandler: reject anonymous requests before their body is parsed or validated.
  app.addHook('onRequest', app.requireUser)

  app.get(
    '/tasks',
    { schema: { tags: ['tasks'], querystring: listQuerySchema, response: { 200: pageSchema(taskSchema) } } },
    async (request) => {
      const { query } = request
      const rows = await db
        .select()
        .from(tasks)
        .where(pageConditions(tasks, currentUser(request).id, query))
        .orderBy(pageOrder(tasks))
        .limit(query.limit + 1)
      return toPage(rows, query.limit, taskFromRow)
    }
  )

  app.get(
    '/tasks/:id',
    { schema: { tags: ['tasks'], params: idParamsSchema, response: { 200: taskSchema } } },
    async (request) => {
      const [row] = await db
        .select()
        .from(tasks)
        .where(ownedLive(tasks, currentUser(request).id, request.params.id))
      if (!row) throw notFound('Task not found')
      return taskFromRow(row)
    }
  )

  app.post(
    '/tasks',
    { schema: { tags: ['tasks'], body: createTaskSchema, response: { 200: taskSchema, 201: taskSchema } } },
    async (request, reply) => {
      const userId = currentUser(request).id
      const { row, created } = await db.transaction((tx) => createTask(tx, userId, request.body, entitlements))
      return reply.status(created ? 201 : 200).send(taskFromRow(row))
    }
  )

  app.patch(
    '/tasks/:id',
    { schema: { tags: ['tasks'], params: idParamsSchema, body: taskUpdateSchema, response: { 200: taskSchema } } },
    async (request) => {
      const [row] = await db
        .update(tasks)
        .set({ ...updateColumns(request.body), updatedAt: new Date() })
        .where(ownedLive(tasks, currentUser(request).id, request.params.id))
        .returning()
      if (!row) throw notFound('Task not found')
      return taskFromRow(row)
    }
  )

  // Deleting leaves a tombstone (for sync), exactly like the desktop app; POST .../restore undoes it.
  app.delete(
    '/tasks/:id',
    { schema: { tags: ['tasks'], params: idParamsSchema, response: { 204: z.null() } } },
    async (request, reply) => {
      const now = new Date()
      const [row] = await db
        .update(tasks)
        .set({ deletedAt: now, updatedAt: now })
        .where(ownedLive(tasks, currentUser(request).id, request.params.id))
        .returning({ id: tasks.id })
      if (!row) throw notFound('Task not found')
      return reply.status(204).send(null)
    }
  )

  app.post(
    '/tasks/:id/restore',
    { schema: { tags: ['tasks'], params: idParamsSchema, response: { 200: taskSchema } } },
    async (request) => {
      const userId = currentUser(request).id
      // Bringing a task back counts against the plan like creating one.
      const row = await db.transaction(async (tx) => {
        const [revived] = await tx
          .update(tasks)
          .set({ deletedAt: null, updatedAt: new Date() })
          .where(and(eq(tasks.userId, userId), eq(tasks.id, request.params.id), isNotNull(tasks.deletedAt)))
          .returning()
        if (revived) await entitlements?.assertWithinLimit(tx, userId, 'task')
        return revived
      })
      if (row) return taskFromRow(row)
      // Restoring a task that isn't deleted is a no-op; one that doesn't exist is not found.
      const [live] = await db
        .select()
        .from(tasks)
        .where(ownedLive(tasks, userId, request.params.id))
      if (!live) throw notFound('Task not found')
      return taskFromRow(live)
    }
  )

  // Marks a recurring task done and creates its next occurrence, atomically. The task row is locked,
  // so two devices completing it at once can't both create a next occurrence: the second gets a 409 -
  // unless it's a retry of the same completion (same nextOccurrence.id), which returns the result again.
  app.post(
    '/tasks/:id/complete-recurring',
    {
      schema: {
        tags: ['tasks'],
        params: idParamsSchema,
        body: completeRecurringBodySchema,
        response: { 200: completeRecurringResultSchema }
      }
    },
    async (request) => {
      const userId = currentUser(request).id
      const { completedAt, nextOccurrence } = request.body
      return db.transaction(async (tx) => {
        const [task] = await tx
          .select()
          .from(tasks)
          .where(ownedLive(tasks, userId, request.params.id))
          .for('update')
        if (!task) throw notFound('Task not found')
        if (!task.recurrence) throw new AppError(409, 'conflict', 'Task is not recurring')

        if (task.completed) {
          const [previousNext] = nextOccurrence.id
            ? await tx
                .select()
                .from(tasks)
                .where(ownedLive(tasks, userId, nextOccurrence.id))
            : []
          if (!previousNext) throw new AppError(409, 'conflict', 'Task is already completed')
          return { completedTask: taskFromRow(task), nextTask: taskFromRow(previousNext) }
        }

        const [completed] = await tx
          .update(tasks)
          .set({ completed: true, completedAt: new Date(completedAt), updatedAt: new Date() })
          .where(ownedLive(tasks, userId, request.params.id))
          .returning()
        const { row: next } = await createTask(tx, userId, nextOccurrence, entitlements)
        return { completedTask: taskFromRow(completed), nextTask: taskFromRow(next) }
      })
    }
  )
}

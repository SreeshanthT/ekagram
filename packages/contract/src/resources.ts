import { z } from 'zod'
import { idSchema, isoDateTimeSchema } from './common'
import { newNoteSchema } from './note'
import { newEventSchema } from './event'
import { newProjectSchema, newSavedFilterSchema } from './project'
import { newTaskSchema, taskSchema } from './task'

// Request and response shapes of the REST resources (tasks, projects, focus sessions, saved filters,
// settings). Entity shapes themselves live next to each entity.

/**
 * Creating accepts an optional client-generated id. Clients that create records offline (all of
 * them) send their own id, which also makes retries safe: repeating a create returns the record
 * instead of making a duplicate.
 */
const withClientId = { id: idSchema.optional() }

export const createTaskSchema = newTaskSchema.extend(withClientId)
export type CreateTask = z.infer<typeof createTaskSchema>

export const createProjectSchema = newProjectSchema.extend(withClientId)
export type CreateProject = z.infer<typeof createProjectSchema>

export const createSavedFilterSchema = newSavedFilterSchema.extend(withClientId)
export type CreateSavedFilter = z.infer<typeof createSavedFilterSchema>

export const createNoteSchema = newNoteSchema.extend(withClientId)
export type CreateNote = z.infer<typeof createNoteSchema>
export const createEventSchema = newEventSchema.extend(withClientId)
export type CreateEvent = z.infer<typeof createEventSchema>

export const createFocusSessionSchema = z.object({
  ...withClientId,
  taskId: idSchema.nullable(),
  eventId: idSchema.nullable().optional(),
  startedAt: isoDateTimeSchema,
  /** A single session can't be longer than a day. */
  durationSeconds: z
    .number()
    .int()
    .min(0)
    .max(24 * 60 * 60)
})
export type CreateFocusSession = z.infer<typeof createFocusSessionSchema>

/** Body of POST /tasks/:id/complete-recurring. */
export const completeRecurringBodySchema = z.object({
  completedAt: isoDateTimeSchema,
  nextOccurrence: createTaskSchema
})
export type CompleteRecurringBody = z.infer<typeof completeRecurringBodySchema>

export const completeRecurringResultSchema = z.object({ completedTask: taskSchema, nextTask: taskSchema })
export type CompleteRecurringResult = z.infer<typeof completeRecurringResultSchema>

/**
 * Keyset pagination: pass the previous page's `nextCursor` as `after`. Lists return live records
 * only; tracking changes incrementally (including deletions) is what sync (/sync/pull) is for.
 */
export const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  after: idSchema.optional()
})
export type ListQuery = z.infer<typeof listQuerySchema>

export const focusSessionListQuerySchema = listQuerySchema.extend({
  /** Only sessions that started at or after this instant. */
  from: isoDateTimeSchema.optional(),
  /** Only sessions that started before this instant. */
  to: isoDateTimeSchema.optional()
})
export type FocusSessionListQuery = z.infer<typeof focusSessionListQuerySchema>

/** A page of results; `nextCursor` is null on the last page. */
export const pageSchema = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() })

export const idParamsSchema = z.object({ id: idSchema })

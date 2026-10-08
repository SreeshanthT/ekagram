import { z } from 'zod'
import { idSchema, isoDateSchema, isoDateTimeSchema, tagSchema, updatedAtSchema } from './common'
import { TASK_NOTES_MAX_LENGTH, TASK_SUBTASKS_MAX, TASK_TITLE_MAX_LENGTH } from './constants'

export const subtaskSchema = z.object({
  id: z.string().min(1).max(200),
  title: z.string().trim().min(1).max(TASK_TITLE_MAX_LENGTH),
  completed: z.boolean()
})
export type Subtask = z.infer<typeof subtaskSchema>

export const recurrenceTypeSchema = z.enum(['daily', 'weekly', 'monthly', 'custom'])
export type RecurrenceType = z.infer<typeof recurrenceTypeSchema>

export const recurrenceRuleSchema = z
  .object({
    type: recurrenceTypeSchema,
    /** Repeat every N days - only meaningful (and required in practice) when type is 'custom'. */
    intervalDays: z.number().int().min(1).max(365).optional(),
    /** ISO date - once the next occurrence's due date would fall after this, recurrence stops. */
    endDate: isoDateSchema.nullable().optional()
  })
  .refine((r) => r.type !== 'custom' || r.intervalDays !== undefined, {
    message: 'intervalDays is required for custom recurrence',
    path: ['intervalDays']
  })
export type RecurrenceRule = z.infer<typeof recurrenceRuleSchema>

export const taskSchema = z.object({
  id: idSchema,
  title: z.string().trim().min(1).max(TASK_TITLE_MAX_LENGTH),
  notes: z.string().max(TASK_NOTES_MAX_LENGTH).optional(),
  /** ISO date, "YYYY-MM-DD" — drives Today/Tomorrow/This Week/Planned bucketing */
  dueDate: isoDateSchema,
  completed: z.boolean(),
  createdAt: z.string(),
  completedAt: isoDateTimeSchema.nullable(),
  estimatedPomodoros: z.number().int().min(1).max(99),
  completedPomodoros: z.number().int().min(0).max(100_000),
  priority: z.boolean(),
  subtasks: z.array(subtaskSchema).max(TASK_SUBTASKS_MAX),
  /** null = one-off. On completion, the next occurrence is auto-created and this instance stays completed. */
  recurrence: recurrenceRuleSchema.nullable(),
  projectId: idSchema.nullable(),
  /** Free-form, cross-cutting labels - distinct from (and orthogonal to) projects. */
  tags: z.array(tagSchema).max(20),
  /** manual sort position within whatever list it's shown in; lower sorts first */
  order: z.number().finite(),
  updatedAt: updatedAtSchema
})
export type Task = z.infer<typeof taskSchema>

export const newTaskSchema = taskSchema.pick({ title: true, dueDate: true }).extend(
  taskSchema
    .pick({
      notes: true,
      estimatedPomodoros: true,
      priority: true,
      recurrence: true,
      projectId: true,
      subtasks: true,
      tags: true
    })
    .partial().shape
)
export type NewTask = z.infer<typeof newTaskSchema>

export const taskUpdateSchema = taskSchema.omit({ id: true, createdAt: true, updatedAt: true }).partial()
export type TaskUpdate = z.infer<typeof taskUpdateSchema>

/** Completes a recurring task and creates its next occurrence in one step. */
export const completeRecurringSchema = z.object({
  id: idSchema,
  completedAt: isoDateTimeSchema,
  nextOccurrence: newTaskSchema
})
export type CompleteRecurring = z.infer<typeof completeRecurringSchema>

export const taskGroupSchema = z.enum(['today', 'tomorrow', 'thisWeek', 'planned', 'completed', 'all'])
export type TaskGroup = z.infer<typeof taskGroupSchema>

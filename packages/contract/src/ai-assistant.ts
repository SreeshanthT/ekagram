import { z } from 'zod'
import { isoDateSchema } from './common'
import {
  AI_ASSISTANT_MAX_ACTIONS,
  AI_ASSISTANT_MESSAGE_MAX_LENGTH,
  AI_ASSISTANT_REPLY_MAX_LENGTH,
  AI_ASSISTANT_WORKSPACE_MAX_LENGTH,
  TASK_NOTES_MAX_LENGTH,
  TASK_SUBTASKS_MAX,
  TASK_TITLE_MAX_LENGTH
} from './constants'
import { localDateTimeSchema } from './event'
import { RELATIVE_DAY_PATTERN } from './relative-day'

// The AI assistant (#229-#231): a floating chat that proposes changes to the person's tasks (and, with
// #230, events and notes). The model never writes anything: it answers with a reply and a list of
// actions, validated here, which the app shows as cards to edit and apply - or not.

/** A workspace item as the model sees it: `t1` for a task (and `e`/`n` for events and notes). The app
 *  maps handles back to records, so the model can't name a record that wasn't shown to it. */
export const aiHandleSchema = z.string().regex(/^[ten]\d{1,4}$/, 'must be a handle from the workspace, e.g. t3')

export const aiAssistantInputSchema = z
  .object({
    message: z.string().trim().min(1).max(AI_ASSISTANT_MESSAGE_MAX_LENGTH),
    /** The person's local date and time, and their zone: what "tomorrow" or "at 5" mean. */
    now: localDateTimeSchema,
    timeZone: z.string().min(1).max(64),
    /** The person's items, as the app wrote them out for the model (with handles), or empty. */
    workspace: z.string().max(AI_ASSISTANT_WORKSPACE_MAX_LENGTH)
  })
  .strict()
export type AiAssistantInput = z.infer<typeof aiAssistantInputSchema>

const title = z.string().trim().min(1).max(TASK_TITLE_MAX_LENGTH)
/** A day: YYYY-MM-DD, or as said ("tomorrow", "next monday", "in 3 days"), which the app resolves. */
export const aiDaySchema = z.union([
  isoDateSchema,
  z
    .string()
    .trim()
    .regex(RELATIVE_DAY_PATTERN, 'must be a date (YYYY-MM-DD) or a day such as "tomorrow" or "next monday"')
])
const pomodoros = z.number().int().min(1).max(99)

export const aiCreateTaskSchema = z.object({
  type: z.literal('create_task'),
  title,
  dueDate: aiDaySchema.optional(),
  estimatedPomodoros: pomodoros.optional(),
  priority: z.boolean().optional(),
  notes: z.string().max(TASK_NOTES_MAX_LENGTH).optional(),
  subtasks: z.array(title).max(TASK_SUBTASKS_MAX).optional(),
  /** A project by its name, as the workspace lists it. */
  project: z.string().max(200).optional()
})

export const aiUpdateTaskSchema = z.object({
  type: z.literal('update_task'),
  ref: aiHandleSchema,
  title: title.optional(),
  dueDate: aiDaySchema.optional(),
  completed: z.boolean().optional(),
  priority: z.boolean().optional(),
  estimatedPomodoros: pomodoros.optional(),
  notes: z.string().max(TASK_NOTES_MAX_LENGTH).optional()
})

export const aiDeleteTaskSchema = z.object({ type: z.literal('delete_task'), ref: aiHandleSchema })

export const aiActionSchema = z.discriminatedUnion('type', [aiCreateTaskSchema, aiUpdateTaskSchema, aiDeleteTaskSchema])
export type AiAction = z.infer<typeof aiActionSchema>
export type AiActionType = AiAction['type']

export const aiAssistantAnswerSchema = z.object({
  /** What the assistant says (Markdown): an answer, what it proposes, or a question back. */
  reply: z.string().trim().min(1).max(AI_ASSISTANT_REPLY_MAX_LENGTH),
  actions: z.array(aiActionSchema).max(AI_ASSISTANT_MAX_ACTIONS).default([])
})
export type AiAssistantAnswer = z.infer<typeof aiAssistantAnswerSchema>

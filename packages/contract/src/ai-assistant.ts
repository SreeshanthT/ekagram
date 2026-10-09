import { z } from 'zod'
import {
  AI_ACTION_TYPES,
  AI_ASSISTANT_MAX_ACTIONS,
  AI_ASSISTANT_MESSAGE_MAX_LENGTH,
  AI_ASSISTANT_REPLY_MAX_LENGTH,
  AI_ASSISTANT_WORKSPACE_MAX_LENGTH,
  EVENT_NOTES_MAX_LENGTH,
  EVENT_REMINDER_MAX_MINUTES,
  EVENT_TITLE_MAX_LENGTH,
  NOTE_BODY_MAX_LENGTH,
  NOTE_TITLE_MAX_LENGTH,
  TASK_NOTES_MAX_LENGTH,
  TASK_SUBTASKS_MAX,
  TASK_TITLE_MAX_LENGTH
} from './constants'
import { localDateTimeSchema } from './event'
import { CLOCK_TIME_MAX_LENGTH, DAY_PHRASE_MAX_LENGTH } from './relative-day'

// The AI assistant (#229-#231): a floating chat that proposes changes to the person's tasks, events
// and notes. The model never writes anything: it answers with a reply and a list of
// actions, validated here, which the app shows as cards to edit and apply - or not.

/** A workspace item as the model sees it: `t` and a few characters for a task (`e`/`n` for events and
 *  notes). The app maps handles back to records, so the model can't name a record it wasn't shown. */
export const aiHandleSchema = z
  .string()
  .regex(/^[ten][0-9a-z]{4,7}$/, 'must be a handle from the workspace, e.g. tk3f9')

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
/** A day, in the person's own words ("tomorrow", "next monday", "oct 20") or as a date: the app works
 *  it out (and asks for one if it can't). */
export const aiDaySchema = z.string().trim().min(1).max(DAY_PHRASE_MAX_LENGTH)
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

/** A time of day, as the person put it ("5pm", "17:30"): the app works it out. */
const clockTime = z.string().trim().min(1).max(CLOCK_TIME_MAX_LENGTH)
const eventTitle = z.string().trim().min(1).max(EVENT_TITLE_MAX_LENGTH)

/** Events (#230). Times are in the person's own zone; how it repeats is one of a few words (the app
 *  writes the rule), and a change is to the whole event or series. */
export const aiCreateEventSchema = z.object({
  type: z.literal('create_event'),
  title: eventTitle,
  date: aiDaySchema,
  /** Without a start, it's an all-day event. */
  start: clockTime.optional(),
  end: clockTime.optional(),
  allDay: z.boolean().optional(),
  repeat: z.enum(['daily', 'weekdays', 'weekly', 'monthly']).optional(),
  reminderMinutes: z.number().int().min(0).max(EVENT_REMINDER_MAX_MINUTES).optional(),
  notes: z.string().max(EVENT_NOTES_MAX_LENGTH).optional()
})

export const aiUpdateEventSchema = z.object({
  type: z.literal('update_event'),
  ref: aiHandleSchema,
  title: eventTitle.optional(),
  date: aiDaySchema.optional(),
  start: clockTime.optional(),
  end: clockTime.optional(),
  allDay: z.boolean().optional()
})

export const aiDeleteEventSchema = z.object({ type: z.literal('delete_event'), ref: aiHandleSchema })

/** Notes (#230): Markdown. A change replaces the title or body, or adds to the end. */
export const aiCreateNoteSchema = z.object({
  type: z.literal('create_note'),
  title: z.string().trim().max(NOTE_TITLE_MAX_LENGTH).default(''),
  body: z.string().max(NOTE_BODY_MAX_LENGTH).default('')
})

export const aiUpdateNoteSchema = z.object({
  type: z.literal('update_note'),
  ref: aiHandleSchema,
  title: z.string().trim().max(NOTE_TITLE_MAX_LENGTH).optional(),
  body: z.string().max(NOTE_BODY_MAX_LENGTH).optional(),
  append: z.string().max(NOTE_BODY_MAX_LENGTH).optional()
})

export const aiDeleteNoteSchema = z.object({ type: z.literal('delete_note'), ref: aiHandleSchema })

const ACTION_SCHEMAS = {
  create_task: aiCreateTaskSchema,
  update_task: aiUpdateTaskSchema,
  delete_task: aiDeleteTaskSchema,
  create_event: aiCreateEventSchema,
  update_event: aiUpdateEventSchema,
  delete_event: aiDeleteEventSchema,
  create_note: aiCreateNoteSchema,
  update_note: aiUpdateNoteSchema,
  delete_note: aiDeleteNoteSchema
} satisfies Record<(typeof AI_ACTION_TYPES)[number], z.ZodObject>

export const aiActionSchema = z.discriminatedUnion(
  'type',
  AI_ACTION_TYPES.map((type) => ACTION_SCHEMAS[type]) as [
    (typeof ACTION_SCHEMAS)[(typeof AI_ACTION_TYPES)[number]],
    ...(typeof ACTION_SCHEMAS)[(typeof AI_ACTION_TYPES)[number]][]
  ]
)
export type AiAction = z.infer<typeof aiActionSchema>
export type AiActionType = AiAction['type']

export const aiAssistantAnswerSchema = z.object({
  /** What the assistant says (Markdown): an answer, what it proposes, or a question back. */
  reply: z.string().trim().min(1).max(AI_ASSISTANT_REPLY_MAX_LENGTH),
  actions: z.array(aiActionSchema).max(AI_ASSISTANT_MAX_ACTIONS).default([])
})
export type AiAssistantAnswer = z.infer<typeof aiAssistantAnswerSchema>

import { z } from 'zod'
import { idSchema } from './common'
import { planSchema } from './entitlements'
import {
  AI_ASK_QUESTION_MAX_LENGTH,
  AI_BREAKDOWN_CONTEXT_MAX_LENGTH,
  AI_BREAKDOWN_MAX_SUBTASKS,
  AI_NOTE_PROMPT_MAX_LENGTH,
  AI_NOTE_TASKS_MAX,
  AI_NOTE_TIDY_MAX_LENGTH,
  NOTE_BODY_MAX_LENGTH,
  NOTE_TITLE_MAX_LENGTH,
  TASK_NOTES_MAX_LENGTH,
  TASK_SUBTASKS_MAX,
  TASK_TITLE_MAX_LENGTH
} from './constants'
import type { AccountFailure } from './device-account'

// The AI gateway (#147, ADR 0008): every AI request goes through the API, which picks the provider
// (Ollama locally, a hosted one in production) so clients never hold a key or know which model ran.

/** A service AI requests may be sent to. `hosted`: a third party's (content leaves Ekagram); otherwise
 *  a model Ekagram runs itself. */
export const aiProcessorSchema = z.object({ id: z.string(), name: z.string(), hosted: z.boolean() })
export type AiProcessor = z.infer<typeof aiProcessorSchema>

/** What a consent agrees to: the ids of the services the person was shown, in order. */
export const aiConsentProvidersSchema = z.array(z.string().max(40)).max(10)

/** Whether AI can be used, and with what (never any key). */
export const aiStatusSchema = z.object({
  available: z.boolean(),
  /** The provider and model answering, e.g. `ollama` / `qwen2.5:7b`; null when AI is off. */
  provider: z.string().nullable(),
  model: z.string().nullable(),
  /** Providers tried in turn when the first is busy. */
  fallbacks: z.array(z.string()),
  /** Every service a request may go to, in order: what the consent names. */
  processors: z.array(aiProcessorSchema),
  /** Whether this account agreed to send content to exactly these, under the current consent. */
  consented: z.boolean(),
  /** This month's AI requests on the account's plan: used, and the limit (null: unlimited). */
  quota: z.object({
    plan: planSchema,
    used: z.number().int().min(0),
    limit: z.number().int().min(0).nullable()
  })
})
export type AiStatus = z.infer<typeof aiStatusSchema>

/** What an AI response streams, as Server-Sent Events (`event: <type>`, `data: <json>`):
 *  - `delta`: `{ text }`, more of the answer (text features)
 *  - `result`: `{ value }`, the whole answer, validated (structured features such as `breakdown`)
 *  - `done`: `{ provider, model, usage: { inputTokens, outputTokens }, cutShort? }`, the end
 *  - `error`: `{ code, message }`, the end, without an answer */
export const aiDeltaEventSchema = z.object({ text: z.string() })
export const aiDoneEventSchema = z.object({
  provider: z.string(),
  model: z.string(),
  usage: z.object({ inputTokens: z.number().int().min(0), outputTokens: z.number().int().min(0) }),
  /** The answer stopped at its length limit, unfinished (a rewrite then isn't the whole note). */
  cutShort: z.boolean().optional()
})
export const aiErrorEventSchema = z.object({ code: z.string(), message: z.string() })
/** A structured feature's answer, validated on the server: one event, before `done`. */
export const aiResultEventSchema = z.object({ value: z.unknown() })
export type AiDoneEvent = z.infer<typeof aiDoneEventSchema>

export type AiStatusResult = { ok: true; status: AiStatus } | { ok: false; reason: AccountFailure }

/** Task breakdown (#148): a task, into subtasks with estimates. The person previews and edits them;
 *  nothing is applied without them. */
export const aiBreakdownInputSchema = z
  .object({
    title: z.string().trim().min(1).max(TASK_TITLE_MAX_LENGTH),
    notes: z.string().max(TASK_NOTES_MAX_LENGTH).optional(),
    /** Anything else worth knowing (what "done" means, constraints). */
    context: z.string().max(AI_BREAKDOWN_CONTEXT_MAX_LENGTH).optional(),
    /** Subtasks the task already has, so they aren't suggested again. */
    existing: z.array(z.string().max(TASK_TITLE_MAX_LENGTH)).max(TASK_SUBTASKS_MAX).optional()
  })
  .strict()
export type AiBreakdownInput = z.infer<typeof aiBreakdownInputSchema>

export const aiBreakdownSchema = z.object({
  subtasks: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(TASK_TITLE_MAX_LENGTH),
        /** Focus sessions it should take. */
        pomodoros: z.number().int().min(1).max(8)
      })
    )
    .min(1)
    .max(AI_BREAKDOWN_MAX_SUBTASKS)
})
export type AiBreakdown = z.infer<typeof aiBreakdownSchema>

/** Notes (#149): drafting a note from a prompt. The answer streams as Markdown. */
export const aiNoteDraftInputSchema = z
  .object({
    prompt: z.string().trim().min(1).max(AI_NOTE_PROMPT_MAX_LENGTH),
    /** The note's title, if it has one already. */
    title: z.string().max(NOTE_TITLE_MAX_LENGTH).optional()
  })
  .strict()
export type AiNoteDraftInput = z.infer<typeof aiNoteDraftInputSchema>

/** Summarizing or tidying a note. The answer streams as Markdown. Tidying rewrites the whole note, so it
 *  takes notes up to AI_NOTE_TIDY_MAX_LENGTH (its answer has to fit). */
export const aiNoteRewriteInputSchema = z
  .object({
    action: z.enum(['summarize', 'tidy']),
    title: z.string().max(NOTE_TITLE_MAX_LENGTH).optional(),
    body: z.string().trim().min(1).max(NOTE_BODY_MAX_LENGTH)
  })
  .strict()
  .refine((input) => input.action !== 'tidy' || input.body.length <= AI_NOTE_TIDY_MAX_LENGTH, {
    message: `Only notes up to ${AI_NOTE_TIDY_MAX_LENGTH} characters can be tidied`,
    path: ['body']
  })
export type AiNoteRewriteInput = z.infer<typeof aiNoteRewriteInputSchema>

/** The tasks in a note, to preview and add. */
export const aiNoteTasksInputSchema = z
  .object({
    title: z.string().max(NOTE_TITLE_MAX_LENGTH).optional(),
    body: z.string().trim().min(1).max(NOTE_BODY_MAX_LENGTH)
  })
  .strict()
export type AiNoteTasksInput = z.infer<typeof aiNoteTasksInputSchema>

export const aiNoteTasksSchema = z.object({
  tasks: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(TASK_TITLE_MAX_LENGTH),
        pomodoros: z.number().int().min(1).max(8)
      })
    )
    .max(AI_NOTE_TASKS_MAX)
})
export type AiNoteTasks = z.infer<typeof aiNoteTasksSchema>

/** "Ask doubts" (#150): questions about one task or note, in a conversation the server keeps. */
/** A task's or note's conversation (#150), or the assistant's (#229, always id `main`). */
export const aiChatSubjectSchema = z
  .object({ kind: z.enum(['task', 'note', 'assistant']), id: idSchema })
  .refine((s) => s.kind !== 'assistant' || s.id === 'main', { message: 'The assistant has one conversation, main' })
/** What "Ask doubts" is about: a task or a note (never the assistant's conversation). */
export const aiAskSubjectSchema = z.object({ kind: z.enum(['task', 'note']), id: idSchema })
export type AiChatSubject = z.infer<typeof aiChatSubjectSchema>

export const aiAskInputSchema = z
  .object({
    subject: aiAskSubjectSchema,
    question: z.string().trim().min(1).max(AI_ASK_QUESTION_MAX_LENGTH),
    /** Ask the last question again, for a new answer in place of the last one. */
    regenerate: z.boolean().optional(),
    /** The task or note as it reads now on this device (only the start of a long note is used). */
    context: z.object({
      title: z.string().max(TASK_TITLE_MAX_LENGTH),
      body: z.string().max(NOTE_BODY_MAX_LENGTH).optional()
    })
  })
  .strict()
export type AiAskInput = z.infer<typeof aiAskInputSchema>

export const aiChatMessageSchema = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  createdAt: z.string()
})
export type AiChatMessage = z.infer<typeof aiChatMessageSchema>

export const aiChatSchema = z.object({ messages: z.array(aiChatMessageSchema) })
export type AiChat = z.infer<typeof aiChatSchema>
export type AiChatResult = { ok: true; chat: AiChat } | { ok: false; reason: AccountFailure }

import { z } from 'zod'
import {
  AI_BREAKDOWN_CONTEXT_MAX_LENGTH,
  AI_BREAKDOWN_MAX_SUBTASKS,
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
  consented: z.boolean()
})
export type AiStatus = z.infer<typeof aiStatusSchema>

/** What an AI response streams, as Server-Sent Events (`event: <type>`, `data: <json>`):
 *  - `delta`: `{ text }`, more of the answer (text features)
 *  - `result`: `{ value }`, the whole answer, validated (structured features such as `breakdown`)
 *  - `done`: `{ provider, model, usage: { inputTokens, outputTokens } }`, the end
 *  - `error`: `{ code, message }`, the end, without an answer */
export const aiDeltaEventSchema = z.object({ text: z.string() })
export const aiDoneEventSchema = z.object({
  provider: z.string(),
  model: z.string(),
  usage: z.object({ inputTokens: z.number().int().min(0), outputTokens: z.number().int().min(0) })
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

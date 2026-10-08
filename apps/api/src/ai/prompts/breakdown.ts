import {
  AI_BREAKDOWN_CONTEXT_MAX_LENGTH,
  AI_BREAKDOWN_MAX_SUBTASKS,
  TASK_NOTES_MAX_LENGTH,
  TASK_TITLE_MAX_LENGTH,
  aiBreakdownInputSchema,
  aiBreakdownSchema,
  type AiBreakdownInput
} from '@ekagram/contract'
import { z } from 'zod'
import type { AiFeature } from '../features'
import { SAFETY_PREAMBLE, untrusted } from '../untrusted'

// Task breakdown (#148): a vague task into subtasks to work through one focus session at a time. The
// answer is a suggestion: the app shows it to edit, and applies only what the person accepts.

/** Version 1. Change the wording here, never per request. */
const SYSTEM = [
  SAFETY_PREAMBLE,
  'Your job: break the task in the user content into concrete subtasks the user can work through one by one.',
  'Each subtask is one short action that starts with a verb and makes sense on its own (under 80 characters), written in the language the task is written in.',
  'Estimate each in pomodoros (25-minute focus sessions): 1 for most, more only for real work that can’t be split.',
  `Give between 2 and ${Math.min(8, AI_BREAKDOWN_MAX_SUBTASKS)} subtasks, in the order to do them. Don’t repeat subtasks the task already has.`,
  'Answer with JSON only, in exactly this form: {"subtasks":[{"title":"…","pomodoros":1}]}'
].join(' ')

/** Enough of the existing subtasks to avoid repeating them, kept short. */
const EXISTING_SHOWN = 60
const EXISTING_TITLE_CHARS = 120

/** The task as the model sees it: one block of user content (title, notes, context, existing subtasks). */
function describe(input: AiBreakdownInput): string {
  const parts = [`Task: ${input.title}`]
  if (input.notes?.trim()) parts.push(`Notes:\n${input.notes.trim()}`)
  if (input.context?.trim()) parts.push(`More about it:\n${input.context.trim()}`)
  if (input.existing?.length) {
    const shown = input.existing.slice(0, EXISTING_SHOWN).map((s) => `- ${s.slice(0, EXISTING_TITLE_CHARS)}`)
    parts.push(`Subtasks it already has:\n${shown.join('\n')}`)
  }
  return parts.join('\n\n')
}

/** Room for the title, the notes, the context, the existing subtasks shown and the labels: nothing
 *  valid is cut. */
const MAX_CONTENT =
  TASK_TITLE_MAX_LENGTH +
  TASK_NOTES_MAX_LENGTH +
  AI_BREAKDOWN_CONTEXT_MAX_LENGTH +
  EXISTING_SHOWN * (EXISTING_TITLE_CHARS + 3) +
  200

// Typed here, listed in features.ts (a type-only import: no cycle at load).
const feature: AiFeature<AiBreakdownInput> = {
  id: 'breakdown',
  input: aiBreakdownInputSchema,
  output: aiBreakdownSchema,
  build: (input) => ({
    system: SYSTEM,
    messages: [{ role: 'user', content: untrusted(describe(input), MAX_CONTENT, 'task') }],
    maxTokens: 1000,
    jsonSchema: z.toJSONSchema(aiBreakdownSchema)
  }),
  sample: (text) => ({
    title: text,
    notes: text,
    context: text.slice(0, AI_BREAKDOWN_CONTEXT_MAX_LENGTH),
    existing: [text]
  })
}
export const breakdown = feature as AiFeature

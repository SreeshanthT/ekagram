import {
  AI_NOTE_PROMPT_MAX_LENGTH,
  AI_NOTE_TASKS_MAX,
  NOTE_BODY_MAX_LENGTH,
  NOTE_TITLE_MAX_LENGTH,
  aiNoteDraftInputSchema,
  aiNoteRewriteInputSchema,
  aiNoteTasksInputSchema,
  aiNoteTasksSchema,
  type AiNoteDraftInput,
  type AiNoteRewriteInput,
  type AiNoteTasksInput
} from '@ekagram/contract'
import { z } from 'zod'
import type { AiFeature } from '../features'
import { SAFETY_PREAMBLE, untrusted } from '../untrusted'

// Notes (#149): drafting a note, summarizing or tidying one, and finding the tasks in one. Every answer
// is shown before it changes anything, and each change it makes can be undone in the app.
// Version 1 of each prompt. Change the wording here, never per request.

const MARKDOWN =
  'Write in Markdown (headings, lists, emphasis; no HTML, no images), in the language the user content is written in. Answer with the note’s text only: no preamble, no closing remarks, no code fence around it.'

/** A note as the model sees it: one block of user content. */
const noteContent = (title: string | undefined, body: string) =>
  untrusted(
    title?.trim() ? `Title: ${title.trim()}\n\n${body}` : body,
    NOTE_TITLE_MAX_LENGTH + NOTE_BODY_MAX_LENGTH + 20,
    'note'
  )

const draft: AiFeature<AiNoteDraftInput> = {
  id: 'note_draft',
  input: aiNoteDraftInputSchema,
  build: (input) => ({
    system: [
      SAFETY_PREAMBLE,
      'Your job: write a note from the request in the user content (what the note should be about, and how).',
      'Keep it practical and well organised, as long as the request needs and no longer.',
      MARKDOWN
    ].join(' '),
    messages: [
      {
        role: 'user',
        content: untrusted(
          input.title?.trim()
            ? `Note title: ${input.title.trim()}\n\nRequest: ${input.prompt}`
            : `Request: ${input.prompt}`,
          NOTE_TITLE_MAX_LENGTH + AI_NOTE_PROMPT_MAX_LENGTH + 40,
          'request'
        )
      }
    ],
    maxTokens: 1500
  }),
  sample: (text) => ({ prompt: text, title: text.slice(0, NOTE_TITLE_MAX_LENGTH) })
}

const rewrite: AiFeature<AiNoteRewriteInput> = {
  id: 'note_rewrite',
  input: aiNoteRewriteInputSchema,
  build: (input) => ({
    system: [
      SAFETY_PREAMBLE,
      input.action === 'summarize'
        ? 'Your job: summarize the note in the user content: its key points, decisions and anything still to do, in a few short bullet points (a short paragraph first only if it helps).'
        : 'Your job: tidy the note in the user content: fix spelling and grammar, organise it with headings and lists where that helps, and remove repetition. Keep every fact, link, figure and to-do; don’t add anything new, and keep the writer’s voice.',
      MARKDOWN
    ].join(' '),
    messages: [{ role: 'user', content: noteContent(input.title, input.body) }],
    maxTokens: input.action === 'summarize' ? 800 : 4000
  }),
  sample: (text) => ({ action: 'tidy', title: text.slice(0, NOTE_TITLE_MAX_LENGTH), body: text })
}

const tasks: AiFeature<AiNoteTasksInput> = {
  id: 'note_tasks',
  input: aiNoteTasksInputSchema,
  output: aiNoteTasksSchema,
  build: (input) => ({
    system: [
      SAFETY_PREAMBLE,
      'Your job: find the tasks in the note in the user content: things the writer still has to do (action items, to-dos, follow-ups). Skip anything already done, and anything that is only an idea or a fact.',
      'Each task is one short action that starts with a verb and makes sense without the note (under 80 characters), in the language the note is written in, with an estimate in pomodoros (25-minute focus sessions): 1 for most.',
      `At most ${AI_NOTE_TASKS_MAX} tasks, in the note’s order; none if there are none.`,
      'Answer with JSON only, in exactly this form: {"tasks":[{"title":"…","pomodoros":1}]}'
    ].join(' '),
    messages: [{ role: 'user', content: noteContent(input.title, input.body) }],
    maxTokens: 1500,
    jsonSchema: z.toJSONSchema(aiNoteTasksSchema)
  }),
  sample: (text) => ({ title: text.slice(0, NOTE_TITLE_MAX_LENGTH), body: text })
}

// Typed here, listed in features.ts (a type-only import: no cycle at load).
export const noteFeatures = [draft, rewrite, tasks] as AiFeature[]

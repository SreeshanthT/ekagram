import {
  AI_ASK_CONTEXT_MAX_CHARS,
  AI_ASK_QUESTION_MAX_LENGTH,
  TASK_TITLE_MAX_LENGTH,
  aiAskInputSchema,
  type AiAskInput
} from '@ekagram/contract'
import type { AiFeature } from '../features'
import { SAFETY_PREAMBLE, untrusted } from '../untrusted'

// "Ask doubts" (#150): questions about one task or note, in a conversation the server keeps. Each
// question goes with the task or note as it reads now (the start of a long note) and the most recent
// part of the conversation (chat.ts), so the prompt stays within bounds however long either gets.

/** Version 1. Change the wording here, never per request. */
const SYSTEM = [
  SAFETY_PREAMBLE,
  'Your job: answer the user’s questions about their task or note, shown first in the user content.',
  'Be clear and practical: explain, suggest next steps or point out what’s missing. Keep answers short unless the question needs more.',
  'If the question has nothing to do with the task or note, answer briefly all the same.',
  'Write in Markdown, in the language of the question.'
].join(' ')

/** The model's fixed reply to the task or note, so the conversation alternates as providers expect. */
const READ_IT = 'I’ve read it. What would you like to know?'

const feature: AiFeature<AiAskInput> = {
  id: 'ask',
  input: aiAskInputSchema,
  chat: (input) => ({ subject: input.subject, question: input.question, regenerate: input.regenerate }),
  build: (input, history = []) => {
    const { title, body } = input.context
    const kind = input.subject.kind
    const context = body?.trim()
      ? `${kind === 'task' ? 'Task' : 'Note'}: ${title}\n\n${body.trim()}`
      : `${kind === 'task' ? 'Task' : 'Note'}: ${title}`
    return {
      system: SYSTEM,
      messages: [
        // A long note is cut to its start (and says so).
        { role: 'user', content: untrusted(context, AI_ASK_CONTEXT_MAX_CHARS, kind) },
        { role: 'assistant', content: READ_IT },
        // Earlier questions are user content too.
        ...history.map((m) =>
          m.role === 'user' ? { ...m, content: untrusted(m.content, AI_ASK_QUESTION_MAX_LENGTH, 'question') } : m
        ),
        { role: 'user', content: untrusted(input.question, AI_ASK_QUESTION_MAX_LENGTH, 'question') }
      ],
      maxTokens: 1000
    }
  },
  sample: (text) => ({
    subject: { kind: 'note', id: 'n1' },
    question: text,
    context: { title: text.slice(0, TASK_TITLE_MAX_LENGTH), body: text }
  })
}

export const ask = feature as AiFeature

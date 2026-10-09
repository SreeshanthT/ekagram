import {
  AI_ASSISTANT_MAX_ACTIONS,
  AI_ASSISTANT_MESSAGE_MAX_LENGTH,
  AI_ASSISTANT_WORKSPACE_MAX_LENGTH,
  aiAssistantAnswerSchema,
  aiAssistantInputSchema,
  type AiAction,
  type AiAssistantAnswer,
  type AiAssistantInput
} from '@ekagram/contract'
import { z } from 'zod'
import type { AiFeature } from '../features'
import { SAFETY_PREAMBLE, untrusted } from '../untrusted'

// The assistant (#229): a conversation that can propose changes to the person's tasks. It answers
// with a reply and actions (JSON, validated); the app shows each action to edit and apply, so nothing
// here changes anything. What's kept of a turn is its reply and a line per proposed action.

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** Version 1. Change the wording here, never per request. */
const SYSTEM = [
  SAFETY_PREAMBLE,
  'You are the person’s assistant for their tasks. The user content has their items (each with a handle such as tk3f9) and their message.',
  'Reply briefly in Markdown, in the language of the message. When they ask for something to be done, propose it as actions; the app shows each action to them, and nothing changes until they apply it.',
  'Actions (JSON):',
  '{"type":"create_task","title":"…","dueDate":"tomorrow","estimatedPomodoros":1,"priority":false,"notes":"…","subtasks":["…"],"project":"a project name from the workspace"} (only title is required);',
  '{"type":"update_task","ref":"tk3f9", and only the fields to change: "title", "dueDate", "completed", "priority", "estimatedPomodoros", "notes"};',
  '{"type":"delete_task","ref":"tk3f9"}.',
  'Use only handles that appear in the workspace; to change something that isn’t there, say so in the reply instead.',
  'Each thing they ask for is its own action ("call Mom tomorrow and move X to Monday" is two: a create_task and an update_task). Never say in the reply that you did or will do something that isn’t in the actions.',
  'For dueDate, copy the person’s own words for the day exactly as they wrote them ("tomorrow", "next Monday", "in 2 weeks", "Oct 20"): the app works out the date. Never work out or write a date yourself, and don’t mention dates in the reply.',
  `At most ${AI_ASSISTANT_MAX_ACTIONS} actions. When the request is unclear, ask in the reply and propose nothing. When they're only talking, propose nothing.`,
  'Answer with JSON only, in exactly this form: {"reply":"…","actions":[…]}'
].join(' ')

/** The person's moment and items, then their message: one block of user content each. */
function describe(input: AiAssistantInput): string {
  const [date, time] = input.now.split('T')
  const today = new Date(`${date}T00:00:00Z`)
  return [
    `Now: ${WEEKDAYS[today.getUTCDay()]} ${date} ${time} (${input.timeZone})`,
    input.workspace.trim() ? `Their items:\n${input.workspace.trim()}` : 'Their items: none yet'
  ].join('\n\n')
}

/** One line per proposed action, for the kept conversation (read on any device, and sent back). */
export function actionSummary(action: AiAction): string {
  switch (action.type) {
    case 'create_task':
      return `create task “${action.title}”${action.dueDate ? ` due ${action.dueDate}` : ''}`
    case 'update_task': {
      const changes = Object.entries(action).filter(([k]) => k !== 'type' && k !== 'ref')
      return `change task ${action.ref}: ${changes.map(([k, v]) => `${k} ${JSON.stringify(v)}`).join(', ')}`
    }
    case 'delete_task':
      return `delete task ${action.ref}`
  }
}

/** What's kept of an answer: its reply, and what it proposed. */
export function transcript(answer: AiAssistantAnswer): string {
  if (answer.actions.length === 0) return answer.reply
  return `${answer.reply}\n\n${answer.actions.map((a) => `- Proposed: ${actionSummary(a)}`).join('\n')}`
}

const feature: AiFeature<AiAssistantInput> = {
  id: 'assistant',
  input: aiAssistantInputSchema,
  output: aiAssistantAnswerSchema,
  chat: (input) => ({ subject: { kind: 'assistant', id: 'main' }, question: input.message }),
  chatTranscript: (value) => transcript(value as AiAssistantAnswer),
  build: (input, history = []) => ({
    system: SYSTEM,
    messages: [
      // The moment and the items first (as they are now), then what was said, then the message.
      { role: 'user', content: untrusted(describe(input), AI_ASSISTANT_WORKSPACE_MAX_LENGTH + 200, 'workspace') },
      { role: 'assistant', content: '{"reply":"Ready.","actions":[]}' },
      ...history.map((m) =>
        m.role === 'user'
          ? { ...m, content: untrusted(m.content, AI_ASSISTANT_MESSAGE_MAX_LENGTH, 'message') }
          : { ...m, content: JSON.stringify({ reply: m.content, actions: [] }) }
      ),
      { role: 'user', content: untrusted(input.message, AI_ASSISTANT_MESSAGE_MAX_LENGTH, 'message') }
    ],
    maxTokens: 1500,
    jsonSchema: z.toJSONSchema(aiAssistantAnswerSchema, { io: 'input' })
  }),
  sample: (text) => ({
    message: text.slice(0, AI_ASSISTANT_MESSAGE_MAX_LENGTH),
    now: '2026-10-09T10:00',
    timeZone: 'Asia/Kolkata',
    workspace: `t1 ${text}`
  })
}

export const assistant = feature as AiFeature

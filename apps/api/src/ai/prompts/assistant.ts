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

// The assistant (#229, #230): a conversation that can propose changes to the person's tasks, events
// and notes. It answers
// with a reply and actions (JSON, validated); the app shows each action to edit and apply, so nothing
// here changes anything. What's kept of a turn is its reply and a line per proposed action.

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** Version 2 (#230: events and notes). Change the wording here, never per request. */
const SYSTEM = [
  SAFETY_PREAMBLE,
  'You are the person’s assistant for their tasks, calendar and notes. The user content has their items (each with a handle such as tk3f9, e8a2c or n5d1f) and their message.',
  'Reply briefly in Markdown, in the language of the message. When they ask for something to be done, propose it as actions; the app shows each action to them, and nothing changes until they apply it.',
  'Actions (JSON; in an update, give only the fields to change):',
  'Tasks: {"type":"create_task","title":"…","dueDate":"tomorrow","estimatedPomodoros":1,"priority":false,"notes":"…","subtasks":["…"],"project":"a project name from the workspace"} (only title is required); {"type":"update_task","ref":"tk3f9","title","dueDate","completed","priority","estimatedPomodoros","notes"}; {"type":"delete_task","ref":"tk3f9"}.',
  'Events (a meeting, appointment or anything at a time): {"type":"create_event","title":"…","date":"next monday","start":"10am","end":"10:30am","repeat":"daily|weekdays|weekly|monthly","reminderMinutes":10,"notes":"…"} (without start it is all day); {"type":"update_event","ref":"e8a2c","title","date","start","end","allDay"}; {"type":"delete_event","ref":"e8a2c"}.',
  'Notes (writing to keep): {"type":"create_note","title":"…","body":"Markdown"}; {"type":"update_note","ref":"n5d1f","title","body" (replaces the text),"append" (adds to the end)}; {"type":"delete_note","ref":"n5d1f"}. "This note" means the open note, if there is one: add to it with append.',
  'A task is something to do; an event happens at a time; a note is writing to keep.',
  'Use only handles that appear in the workspace; to change something that isn’t there, say so in the reply instead.',
  'Each thing they ask for is its own action ("call Mom tomorrow and move X to Monday" is two). Never say in the reply that you did or will do something that isn’t in the actions.',
  'For dueDate and date, copy the person’s own words for the day exactly as they wrote them ("tomorrow", "next Monday", "in 2 weeks", "Oct 20"), and for start and end their words for the time ("10am", "17:30"): the app works them out. Never work out or write a date yourself, and don’t mention dates in the reply.',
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
  /** An update's fields, as `name value`. */
  const changes = () =>
    Object.entries(action)
      .filter(([k]) => k !== 'type' && k !== 'ref')
      .map(([k, v]) => `${k} ${JSON.stringify(v)}`)
      .join(', ')
  switch (action.type) {
    case 'create_task':
      return `create task “${action.title}”${action.dueDate ? ` due ${action.dueDate}` : ''}`
    case 'update_task':
      return `change task ${action.ref}: ${changes()}`
    case 'delete_task':
      return `delete task ${action.ref}`
    case 'create_event':
      return `create event “${action.title}” ${action.date}${action.start ? ` ${action.start}${action.end ? `–${action.end}` : ''}` : ' all day'}${action.repeat ? `, repeating ${action.repeat}` : ''}`
    case 'update_event':
      return `change event ${action.ref}: ${changes()}`
    case 'delete_event':
      return `delete event ${action.ref}`
    case 'create_note':
      return `create note “${action.title || 'Untitled'}”`
    case 'update_note':
      return `change note ${action.ref}: ${[
        action.title !== undefined ? `title ${JSON.stringify(action.title)}` : '',
        action.body !== undefined ? 'new text' : '',
        action.append !== undefined ? 'added text' : ''
      ]
        .filter(Boolean)
        .join(', ')}`
    case 'delete_note':
      return `delete note ${action.ref}`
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

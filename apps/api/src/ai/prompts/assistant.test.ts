import { aiAssistantAnswerSchema } from '@ekagram/contract'
import { describe, expect, it } from 'vitest'
import { assistant, transcript } from './assistant'

describe('the assistant', () => {
  it('keeps a turn as its reply and a line per proposed action', () => {
    const answer = aiAssistantAnswerSchema.parse({
      reply: 'Done — here’s the plan.',
      actions: [
        { type: 'create_task', title: 'Call Mom', dueDate: '2026-10-10' },
        { type: 'update_task', ref: 'tq7m2', dueDate: '2026-10-16', completed: true },
        { type: 'delete_task', ref: 't9x0a' }
      ]
    })
    expect(transcript(answer)).toBe(
      [
        'Done — here’s the plan.',
        '',
        '- Proposed: create task “Call Mom” due 2026-10-10',
        '- Proposed: change task tq7m2: dueDate "2026-10-16", completed true',
        '- Proposed: delete task t9x0a'
      ].join('\n')
    )
    expect(transcript(aiAssistantAnswerSchema.parse({ reply: 'Hi!' }))).toBe('Hi!')
  })

  it('summarizes event and note actions too', () => {
    const answer = aiAssistantAnswerSchema.parse({
      reply: 'Here you go.',
      actions: [
        { type: 'create_event', title: 'Team sync', date: 'monday', start: '10am', end: '10:30am', repeat: 'weekly' },
        { type: 'create_event', title: 'Holiday', date: 'Dec 25' },
        { type: 'update_event', ref: 'e8a2c', start: '11am' },
        { type: 'create_note', title: 'Packing', body: '- Water' },
        { type: 'update_note', ref: 'n5d1f', append: '- Snacks' },
        { type: 'delete_note', ref: 'n5d1f' }
      ]
    })
    expect(transcript(answer).split('\n').slice(2)).toEqual([
      '- Proposed: create event “Team sync” monday 10am–10:30am, repeating weekly',
      '- Proposed: create event “Holiday” Dec 25 all day',
      '- Proposed: change event e8a2c: start "11am"',
      '- Proposed: create note “Packing”',
      '- Proposed: change note n5d1f: added text',
      '- Proposed: delete note n5d1f'
    ])
  })

  it('refuses actions that don’t fit: an invented id, a bad date, too many', () => {
    const bad = [
      { type: 'delete_task', ref: 'a8f3c2-real-id' },
      { type: 'create_task', title: 'x', dueDate: 'x'.repeat(41) },
      { type: 'launch_rocket' }
    ]
    for (const action of bad)
      expect(aiAssistantAnswerSchema.safeParse({ reply: 'ok', actions: [action] }).success).toBe(false)
    const many = Array.from({ length: 11 }, () => ({ type: 'create_task', title: 'x' }))
    expect(aiAssistantAnswerSchema.safeParse({ reply: 'ok', actions: many }).success).toBe(false)
  })

  it('tells the model the day, and sends the workspace and message as user content', () => {
    const request = assistant.build(
      assistant.input.parse({
        message: 'Move tk3f9 to Friday',
        now: '2026-10-09T17:30',
        timeZone: 'Asia/Kolkata',
        workspace: 'tk3f9 “Report”'
      }),
      [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello!' }
      ]
    )
    const [workspace, , earlierQ, earlierA, message] = request.messages
    expect(workspace.content).toContain('Now: Friday 2026-10-09 17:30 (Asia/Kolkata)')
    expect(workspace.content).toMatch(/^<user_content kind="workspace">/)
    expect(earlierQ.content).toMatch(/^<user_content kind="message">\nHi/)
    expect(JSON.parse(earlierA.content)).toEqual({ reply: 'Hello!', actions: [] })
    expect(message.content).toMatch(/^<user_content kind="message">\nMove tk3f9 to Friday/)
    expect(request.system).not.toContain('Move tk3f9')
  })
})

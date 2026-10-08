import { describe, expect, it } from 'vitest'
import { NOTE_BODY_MAX_LENGTH } from '@ekagram/contract/constants'
import { applyToBody, noteTasksOf } from './NoteAi'

describe('applying an answer to a note', () => {
  const body = 'Met with Sam.\nShip on Friday.\n'

  it('adds a draft after what’s there, or fills an empty note', () => {
    expect(applyToBody('draft', body, '\n## Plan\n- Pack\n', 'Summary')).toBe(
      'Met with Sam.\nShip on Friday.\n\n## Plan\n- Pack'
    )
    expect(applyToBody('draft', '  \n', 'Hello', 'Summary')).toBe('Hello')
  })

  it('puts a summary on top, under a heading, and replaces a note it tidies', () => {
    expect(applyToBody('summarize', body, '- Ships Friday', 'Summary')).toBe(
      '## Summary\n\n- Ships Friday\n\nMet with Sam.\nShip on Friday.'
    )
    expect(applyToBody('tidy', body, '# Meeting\n\n- Ship on Friday', 'Summary')).toBe('# Meeting\n\n- Ship on Friday')
  })

  it('won’t make a note longer than a note can be (nothing of it is cut instead)', () => {
    const full = 'x'.repeat(NOTE_BODY_MAX_LENGTH - 10)
    expect(applyToBody('draft', full, 'more than ten characters', 'Summary')).toBeNull()
    expect(applyToBody('summarize', full, 'a summary', 'Summary')).toBeNull()
    expect(applyToBody('draft', full, 'short', 'Summary')).toBe(`${full}\n\nshort`)
  })
})

describe('reading the tasks found in a note', () => {
  it('reads them as suggestions, or none', () => {
    expect(noteTasksOf({ tasks: [{ title: 'Email Sam', pomodoros: 1 }] })).toEqual([
      { key: 0, title: 'Email Sam', pomodoros: 1, include: true }
    ])
    expect(noteTasksOf({ tasks: [] })).toBeNull()
    expect(noteTasksOf('nope')).toBeNull()
  })
})

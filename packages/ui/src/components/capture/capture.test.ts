import { describe, expect, it } from 'vitest'
import { captured, isCaptureShortcut } from './capture'

const today = '2026-10-03'

describe('quick capture', () => {
  it('saves nothing for empty text', () => {
    expect(captured('note', '   \n ', today)).toBeNull()
    expect(captured('task', '', today)).toBeNull()
  })

  it('keeps a note’s text as its Markdown body', () => {
    expect(captured('note', '  # Idea\n- one\n', today)).toEqual({
      kind: 'note',
      input: { kind: 'note', title: '', body: '# Idea\n- one' }
    })
  })

  it('makes the first line a task’s title and the rest its notes, due today', () => {
    expect(captured('task', 'Call the bank\nabout the card\n', today)).toEqual({
      kind: 'task',
      input: { title: 'Call the bank', dueDate: today, notes: 'about the card' }
    })
    expect(captured('task', 'Just a title', today)).toEqual({
      kind: 'task',
      input: { title: 'Just a title', dueDate: today }
    })
  })

  it('never cuts text off: a long first line stays whole in the notes, and what does not fit is refused', () => {
    const line = 'x'.repeat(600)
    const result = captured('task', line, today)
    expect(result).toMatchObject({ kind: 'task', input: { notes: line } })
    expect(result !== null && result !== 'tooLong' && result.input.title.length).toBe(500)
    expect(captured('task', `title\n${'y'.repeat(5001)}`, today)).toBe('tooLong')
    expect(captured('note', 'z'.repeat(50_001), today)).toBe('tooLong')
  })

  it('opens with Ctrl+Alt+N or Cmd+Option+N, but not AltGr+N (a letter on some keyboards)', () => {
    const key = (init: KeyboardEventInit & { altGraph?: boolean }) =>
      ({
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        code: 'KeyN',
        ...init,
        getModifierState: (k: string) => k === 'AltGraph' && !!init.altGraph
      }) as unknown as KeyboardEvent
    expect(isCaptureShortcut(key({ ctrlKey: true, altKey: true }))).toBe(true)
    expect(isCaptureShortcut(key({ metaKey: true, altKey: true }))).toBe(true)
    expect(isCaptureShortcut(key({ ctrlKey: true, altKey: true, altGraph: true }))).toBe(false)
    expect(isCaptureShortcut(key({ ctrlKey: true }))).toBe(false)
    expect(isCaptureShortcut(key({ ctrlKey: true, altKey: true, shiftKey: true }))).toBe(false)
    expect(isCaptureShortcut(key({ ctrlKey: true, altKey: true, code: 'KeyM' }))).toBe(false)
  })
})

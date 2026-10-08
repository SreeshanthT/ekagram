import { describe, expect, it } from 'vitest'
import { suggestionsOf } from './AiBreakdown'

describe('reading suggested subtasks', () => {
  it('keeps usable suggestions, tidied, ready to include', () => {
    expect(
      suggestionsOf({
        subtasks: [
          { title: '  Outline the talk ', pomodoros: 2 },
          { title: '', pomodoros: 1 },
          { title: 'Rehearse', pomodoros: 40 },
          { title: 'Book a room', pomodoros: 'two' },
          { nope: true }
        ]
      })
    ).toEqual([
      { key: 0, title: 'Outline the talk', pomodoros: 2, include: true },
      { key: 1, title: 'Rehearse', pomodoros: 8, include: true },
      { key: 2, title: 'Book a room', pomodoros: 1, include: true }
    ])
  })

  it('reads anything else as no suggestions', () => {
    expect(suggestionsOf(null)).toBeNull()
    expect(suggestionsOf({ subtasks: [] })).toBeNull()
    expect(suggestionsOf({ subtasks: 'Draft' })).toBeNull()
    expect(
      suggestionsOf({ subtasks: Array.from({ length: 30 }, (_, i) => ({ title: `S${i}`, pomodoros: 1 })) })
    ).toHaveLength(12)
  })
})

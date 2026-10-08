import { describe, expect, it } from 'vitest'
import { taskContext } from './askContext'

describe('a task as “Ask doubts” sends it', () => {
  it('is its notes, then its subtasks with whether each is done', () => {
    expect(
      taskContext(' Draft first. ', [
        { title: 'Outline', completed: true },
        { title: 'Slides', completed: false }
      ])
    ).toBe('Draft first.\n\nSubtasks:\n- [x] Outline\n- [ ] Slides')
    expect(taskContext('', [])).toBe('')
    expect(taskContext('', [{ title: 'One', completed: false }])).toBe('Subtasks:\n- [ ] One')
  })
})

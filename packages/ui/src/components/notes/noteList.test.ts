import { describe, expect, it } from 'vitest'
import type { Note, Task } from '@ekagram/contract'
import { linkedTask, noteHeading, noteSnippet, tasksById, viewCounts, visibleNotes } from './noteList'

const note = (overrides: Partial<Note>): Note => ({
  id: 'n',
  kind: 'note',
  title: '',
  body: '',
  color: null,
  pinned: false,
  taskId: null,
  eventId: null,
  order: 0,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  ...overrides
})

const task = { id: 't1', title: 'Write report' } as Task
const tasks = tasksById([task])

describe('the notes list', () => {
  it('names a note by its title, else its first line with words, without Markdown marks', () => {
    expect(noteHeading(note({ title: 'Ideas', body: '# Other' }))).toBe('Ideas')
    expect(noteHeading(note({ body: '\n\n## **Plan** for _today_\nmore' }))).toBe('Plan for today')
    expect(noteHeading(note({ body: '- [ ] buy milk' }))).toBe('buy milk')
    expect(noteHeading(note({ body: '1. first' }))).toBe('first')
    expect(noteHeading(note({ body: '```js\nconst a = 1\n```' }))).toBe('const a = 1')
    expect(noteHeading(note({ body: '---\n\n***\nReal text' }))).toBe('Real text')
    expect(noteHeading(note({}))).toBe('')
  })

  it('shortens the body to one line of plain text', () => {
    expect(noteSnippet(note({ body: 'a\n\nb   c' }))).toBe('a b c')
    expect(noteSnippet(note({ body: '# Plan\n- **first** step\n- [ ] [docs](https://x.example)\n---' }))).toBe(
      'Plan first step docs'
    )
    expect(noteSnippet(note({ body: 'x'.repeat(200) }), 10)).toBe(`${'x'.repeat(9)}…`)
  })

  it('reads a link to a task that is gone as no link', () => {
    expect(linkedTask(note({ taskId: 't1' }), tasks)).toBe(task)
    expect(linkedTask(note({ taskId: 'deleted' }), tasks)).toBeNull()
  })

  const notes = [
    note({ id: 'old', title: 'Old', order: 1, updatedAt: '2026-10-05T00:00:00.000Z' }),
    note({ id: 'new', title: 'New', body: 'about milk', order: 5 }),
    note({ id: 'pin', title: 'Pinned', pinned: true, order: 0 }),
    note({ id: 'sticky', kind: 'sticky', body: 'call Sam', order: 4 }),
    note({ id: 'linked', title: 'Draft', taskId: 't1', order: 2 }),
    note({ id: 'dangling', title: 'Gone', taskId: 'deleted', order: 3 })
  ]
  const ids = (view: Parameters<typeof visibleNotes>[2], query = '') =>
    visibleNotes(notes, tasks, view, query).map((n) => n.id)

  it('lists pinned first, then newest first by order; an edit does not move a note', () => {
    expect(ids('all')).toEqual(['pin', 'new', 'sticky', 'dangling', 'linked', 'old'])
  })

  it('filters by view and search, and counts each view', () => {
    expect(ids('pinned')).toEqual(['pin'])
    expect(ids('linked')).toEqual(['linked'])
    expect(ids('sticky')).toEqual(['sticky'])
    expect(ids('all', 'MILK')).toEqual(['new'])
    expect(ids('all', 'report')).toEqual(['linked']) // the linked task's title
    expect(ids('all', '  sam ')).toEqual(['sticky'])
    expect(viewCounts(notes, tasks)).toEqual({ all: 6, pinned: 1, linked: 1, sticky: 1 })
  })
})

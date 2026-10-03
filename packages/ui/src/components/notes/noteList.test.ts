import { describe, expect, it } from 'vitest'
import type { Note, Task } from '@ekagram/contract'
import { linkedTask, noteHeading, noteSnippet, visibleNotes } from './noteList'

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

describe('the notes list', () => {
  it('names a note by its title, else its first line without Markdown marks', () => {
    expect(noteHeading(note({ title: 'Ideas', body: '# Other' }))).toBe('Ideas')
    expect(noteHeading(note({ body: '\n\n## **Plan** for _today_\nmore' }))).toBe('Plan for today')
    expect(noteHeading(note({ body: '- [ ] buy milk' }))).toBe('buy milk')
    expect(noteHeading(note({ body: '1. first' }))).toBe('first')
    expect(noteHeading(note({}))).toBe('')
  })

  it('shortens the body to one line', () => {
    expect(noteSnippet(note({ body: 'a\n\nb   c' }))).toBe('a b c')
    expect(noteSnippet(note({ body: '# Plan\n- **first** step\n- [ ] [docs](https://x.example)' }))).toBe(
      'Plan first step docs'
    )
    expect(noteSnippet(note({ body: 'x'.repeat(200) }), 10)).toBe(`${'x'.repeat(9)}…`)
  })

  it('reads a link to a task that is gone as no link', () => {
    expect(linkedTask(note({ taskId: 't1' }), [task])).toBe(task)
    expect(linkedTask(note({ taskId: 'deleted' }), [task])).toBeNull()
  })

  it('filters by view and search, pinned first, then most recently edited', () => {
    const notes = [
      note({ id: 'old', title: 'Old', updatedAt: '2026-10-01T00:00:00.000Z' }),
      note({ id: 'new', title: 'New', body: 'about milk', updatedAt: '2026-10-03T00:00:00.000Z' }),
      note({ id: 'pin', title: 'Pinned', pinned: true, updatedAt: '2026-09-01T00:00:00.000Z' }),
      note({ id: 'sticky', kind: 'sticky', body: 'call Sam', updatedAt: '2026-10-02T00:00:00.000Z' }),
      note({ id: 'linked', title: 'Draft', taskId: 't1', updatedAt: '2026-09-15T00:00:00.000Z' }),
      note({ id: 'dangling', title: 'Gone', taskId: 'deleted' })
    ]
    const ids = (view: Parameters<typeof visibleNotes>[2], query = '') =>
      visibleNotes(notes, [task], view, query).map((n) => n.id)
    expect(ids('all')).toEqual(['pin', 'new', 'sticky', 'old', 'dangling', 'linked'])
    expect(ids('pinned')).toEqual(['pin'])
    expect(ids('linked')).toEqual(['linked'])
    expect(ids('sticky')).toEqual(['sticky'])
    expect(ids('all', 'MILK')).toEqual(['new'])
    expect(ids('all', 'report')).toEqual(['linked']) // the linked task's title
    expect(ids('all', '  sam ')).toEqual(['sticky'])
  })
})

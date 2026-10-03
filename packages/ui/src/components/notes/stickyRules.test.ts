import { describe, expect, it } from 'vitest'
import type { Note } from '@ekagram/contract'
import { boardNotes, orderForMove, stickyColor, DEFAULT_STICKY_COLOR } from './stickyRules'

const sticky = (id: string, order: number, overrides: Partial<Note> = {}): Note => ({
  id,
  kind: 'sticky',
  title: '',
  body: id,
  color: null,
  pinned: false,
  taskId: null,
  eventId: null,
  order,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  ...overrides
})

const board = [sticky('a', 10), sticky('b', 20), sticky('c', 30)]
/** The board after giving `id` the order for `index`. */
const move = (id: string, index: number) => {
  const order = orderForMove(board, id, index)
  return order === null ? null : boardNotes(board.map((n) => (n.id === id ? { ...n, order } : n))).map((n) => n.id)
}

describe('the sticky board', () => {
  it('shows only sticky notes, in their arranged order, ties by id', () => {
    const notes = [sticky('z', 5), sticky('y', 5), { ...sticky('n', 1), kind: 'note' as const }, sticky('x', 2)]
    expect(boardNotes(notes).map((n) => n.id)).toEqual(['x', 'y', 'z'])
  })

  it('moves a note to any place, changing only that note', () => {
    expect(move('c', 0)).toEqual(['c', 'a', 'b'])
    expect(move('a', 2)).toEqual(['b', 'c', 'a'])
    expect(move('a', 1)).toEqual(['b', 'a', 'c'])
    expect(move('c', 1)).toEqual(['a', 'c', 'b'])
    expect(orderForMove(board, 'a', 1)).toBe(25)
  })

  it('does nothing for a move to where the note already is, or for an unknown note', () => {
    expect(orderForMove(board, 'b', 1)).toBeNull()
    expect(orderForMove(board, 'nope', 0)).toBeNull()
    expect(orderForMove([sticky('a', 1)], 'a', 0)).toBeNull()
  })

  it('keeps indexes past either end on the board', () => {
    expect(move('a', 99)).toEqual(['b', 'c', 'a'])
    expect(move('c', -3)).toEqual(['c', 'a', 'b'])
  })

  it('gives a note without a color the default one', () => {
    expect(stickyColor(sticky('a', 1))).toBe(DEFAULT_STICKY_COLOR)
    expect(stickyColor(sticky('a', 1, { color: '#a8c8ff' }))).toBe('#a8c8ff')
  })
})

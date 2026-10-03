import { describe, expect, it } from 'vitest'
import type { Note } from '@ekagram/contract'
import { boardNotes, dropIndex, planMove, stickyColor, DEFAULT_STICKY_COLOR } from './stickyRules'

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

/** The board after a move, and how many notes it changed. */
function move(board: Note[], id: string, index: number) {
  const changes = planMove(board, id, index)
  if (!changes) return null
  const orders = new Map(changes.map((c) => [c.id, c.order]))
  const after = boardNotes(board.map((n) => ({ ...n, order: orders.get(n.id) ?? n.order })))
  return { ids: after.map((n) => n.id), changed: changes.length, board: after }
}

const board = [sticky('a', 10), sticky('b', 20), sticky('c', 30)]

describe('the sticky board', () => {
  it('shows only sticky notes, in their arranged order, ties by id', () => {
    const notes = [sticky('z', 5), sticky('y', 5), { ...sticky('n', 1), kind: 'note' as const }, sticky('x', 2)]
    expect(boardNotes(notes).map((n) => n.id)).toEqual(['x', 'y', 'z'])
  })

  it('moves a note to any place, changing only that note', () => {
    expect(move(board, 'c', 0)).toMatchObject({ ids: ['c', 'a', 'b'], changed: 1 })
    expect(move(board, 'a', 2)).toMatchObject({ ids: ['b', 'c', 'a'], changed: 1 })
    expect(move(board, 'a', 1)).toMatchObject({ ids: ['b', 'a', 'c'], changed: 1 })
    expect(move(board, 'c', 1)).toMatchObject({ ids: ['a', 'c', 'b'], changed: 1 })
    expect(planMove(board, 'a', 1)).toEqual([{ id: 'a', order: 25 }])
  })

  it('does nothing for a move to where the note already is, or for an unknown note', () => {
    expect(planMove(board, 'b', 1)).toBeNull()
    expect(planMove(board, 'nope', 0)).toBeNull()
    expect(planMove([sticky('a', 1)], 'a', 0)).toBeNull()
  })

  it('keeps indexes past either end on the board', () => {
    expect(move(board, 'a', 99)?.ids).toEqual(['b', 'c', 'a'])
    expect(move(board, 'c', -3)?.ids).toEqual(['c', 'a', 'b'])
  })

  it('numbers the board afresh when two neighbours leave no room, so a move always happens', () => {
    const tied = [sticky('a', 5), sticky('b', 5), sticky('c', 5)]
    expect(move(tied, 'c', 1)?.ids).toEqual(['a', 'c', 'b'])
    expect(move(tied, 'a', 1)?.ids).toEqual(['b', 'a', 'c'])

    // Timestamps as orders, and many moves into the same gap: every one still moves the note.
    let current = [sticky('x', 1_791_000_000_000), sticky('y', 1_791_000_001_000), sticky('m', 1_791_000_002_000)]
    for (let i = 0; i < 60; i++) {
      const moved = move(current, 'm', 1)!
      expect(moved.ids).toEqual(['x', 'm', 'y'])
      current = moved.board
      const back = move(current, 'm', 2)!
      expect(back.ids).toEqual(['x', 'y', 'm'])
      // Back at the end, then into the shrinking gap again.
      current = back.board.map((n) => (n.id === 'y' ? { ...n, order: (current[0].order + n.order) / 2 } : n))
    }
  })

  it('works out where a drop lands, gaps between cards included', () => {
    // Two rows of two 100x100 cards, 20px apart.
    const boxes = [
      { left: 0, top: 0, width: 100, height: 100 },
      { left: 120, top: 0, width: 100, height: 100 },
      { left: 0, top: 120, width: 100, height: 100 },
      { left: 120, top: 120, width: 100, height: 100 }
    ]
    expect(dropIndex(boxes, 10, 50)).toBe(0) // left half of the first
    expect(dropIndex(boxes, 80, 50)).toBe(1) // right half of the first
    expect(dropIndex(boxes, 110, 50)).toBe(1) // the gap between the first two
    expect(dropIndex(boxes, 300, 50)).toBe(2) // right of the first row: before the next row
    expect(dropIndex(boxes, 50, 110)).toBe(2) // the gap between rows
    expect(dropIndex(boxes, 300, 300)).toBe(4) // past everything
  })

  it('gives a note without a color the default one', () => {
    expect(stickyColor(sticky('a', 1))).toBe(DEFAULT_STICKY_COLOR)
    expect(stickyColor(sticky('a', 1, { color: '#a8c8ff' }))).toBe('#a8c8ff')
  })
})

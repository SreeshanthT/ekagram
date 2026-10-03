import type { Note } from '@ekagram/contract'

// The sticky board's rules (#138), as pure functions.

/** Sticky colors: light enough for dark text, distinct from one another. */
export const STICKY_COLORS = ['#f6d365', '#ffb38a', '#f7a8b8', '#d4b8ff', '#a8c8ff', '#9be7c4'] as const
export const DEFAULT_STICKY_COLOR = STICKY_COLORS[0]

/** A sticky note's color, the default for none. */
export const stickyColor = (note: Pick<Note, 'color'>): string => note.color ?? DEFAULT_STICKY_COLOR

const byBoardOrder = (a: Note, b: Note) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** The board's sticky notes, in their arranged order (oldest first; ties by id, as on every device). */
export function boardNotes(notes: Note[]): Note[] {
  return notes.filter((n) => n.kind === 'sticky').sort(byBoardOrder)
}

/** A new order for one note. */
export interface OrderChange {
  id: string
  order: number
}

/**
 * The order changes that put note `id` at `index` (its place once moved), or null if it's already
 * there. Normally only the moved note changes, placed between its new neighbours. When they leave no
 * room (equal orders, or a gap worn down by many moves), the board is numbered afresh instead.
 */
export function planMove(board: Note[], id: string, index: number): OrderChange[] | null {
  const from = board.findIndex((n) => n.id === id)
  if (from === -1) return null
  const others = board.filter((n) => n.id !== id)
  const at = Math.max(0, Math.min(others.length, index))
  if (at === from) return null
  const before = others[at - 1]
  const after = others[at]
  const order = !before ? after.order - 1 : !after ? before.order + 1 : (before.order + after.order) / 2
  if ((!before || order > before.order) && (!after || order < after.order)) return [{ id, order }]
  const arranged = [...others.slice(0, at), board[from], ...others.slice(at)]
  return arranged.map((n, i) => ({ id: n.id, order: i + 1 })).filter((c, i) => c.order !== arranged[i].order)
}

/** A card's box on screen. */
interface Box {
  left: number
  top: number
  width: number
  height: number
}

/**
 * Where a note dropped at (x, y) goes among the cards laid out in reading order: before the first
 * card that's below the point's row, or on its row and right of the point's half. Past them all: the
 * end. The gaps between cards count, so a drop between two cards lands between them.
 */
export function dropIndex(boxes: Box[], x: number, y: number): number {
  const i = boxes.findIndex((b) => y < b.top || (y <= b.top + b.height && x < b.left + b.width / 2))
  return i === -1 ? boxes.length : i
}

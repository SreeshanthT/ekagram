import type { Note } from '@ekagram/contract'

// The sticky board's rules (#138), as pure functions.

/** Sticky colors: light enough for dark text, distinct from one another. */
export const STICKY_COLORS = ['#f6d365', '#ffb38a', '#f7a8b8', '#d4b8ff', '#a8c8ff', '#9be7c4'] as const
export const DEFAULT_STICKY_COLOR = STICKY_COLORS[0]

/** A sticky note's color, the default for none. */
export const stickyColor = (note: Note): string => note.color ?? DEFAULT_STICKY_COLOR

/** The board's sticky notes, in their arranged order (oldest first; ties by id, as on every device). */
export function boardNotes(notes: Note[]): Note[] {
  return notes
    .filter((n) => n.kind === 'sticky')
    .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/**
 * The order that puts note `id` at `index` among the board's notes (as they'd be without it), placed
 * between its new neighbours so no other note needs to change. Null if it's already there.
 */
export function orderForMove(board: Note[], id: string, index: number): number | null {
  const from = board.findIndex((n) => n.id === id)
  if (from === -1) return null
  const others = board.filter((n) => n.id !== id)
  const at = Math.max(0, Math.min(others.length, index))
  if (at === from) return null
  const before = others[at - 1]
  const after = others[at]
  if (!before && !after) return null
  if (!before) return after.order - 1
  if (!after) return before.order + 1
  return (before.order + after.order) / 2
}

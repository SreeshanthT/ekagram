import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { NewNote, NewTask } from '@ekagram/contract'
import { NOTE_BODY_MAX_LENGTH } from '@ekagram/contract/constants'

// Quick capture (#139): what a captured thought becomes. Pure, so the rules are easy to test.

export type CaptureKind = 'note' | 'task'

/** A task's title is one line, at most this long, and its notes at most this long (the contract's limits). */
const TASK_TITLE_MAX = 500
const TASK_NOTES_MAX = 5000

export type Captured = { kind: 'note'; input: NewNote } | { kind: 'task'; input: NewTask }

/**
 * The note or task for captured text: null if there's nothing to save, 'tooLong' if it doesn't fit
 * (nothing is ever cut off). A note keeps the text as its Markdown body (its first line names it in
 * lists). A task takes the first line as its title and the rest as its notes, due `today`.
 */
export function captured(kind: CaptureKind, text: string, today: string): Captured | 'tooLong' | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  if (kind === 'note') {
    if (trimmed.length > NOTE_BODY_MAX_LENGTH) return 'tooLong'
    return { kind, input: { kind: 'note', title: '', body: trimmed } }
  }
  const [first, ...rest] = trimmed.split('\n')
  let title = first.trim()
  let notes = rest.join('\n').trim()
  if (title.length > TASK_TITLE_MAX) {
    // A very long line: the title is its start, and the whole line is kept in the notes.
    notes = [first.trim(), notes].filter(Boolean).join('\n')
    title = `${title.slice(0, TASK_TITLE_MAX - 1)}…`
  }
  if (notes.length > TASK_NOTES_MAX) return 'tooLong'
  return { kind, input: { title, dueDate: today, ...(notes ? { notes } : {}) } }
}

/** The capture shortcut: Ctrl+Alt+N, or Cmd+Option+N on a Mac (the same keys the desktop app uses). */
export function isCaptureShortcut(e: KeyboardEvent | ReactKeyboardEvent): boolean {
  // AltGr reports as Ctrl+Alt on Windows; AltGr+N types a letter on some keyboards (ń), so leave it be.
  if (e.getModifierState?.('AltGraph')) return false
  return (e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && e.code === 'KeyN'
}

import type { Note, Task } from '@ekagram/contract'

// What the notes list shows: pure functions, so the rules are easy to test.

export type NoteView = 'all' | 'pinned' | 'linked' | 'sticky'
export const NOTE_VIEWS: NoteView[] = ['all', 'pinned', 'linked', 'sticky']

/** Tasks by id, built once for a list rather than searched per note. */
export const tasksById = (tasks: Task[]): Map<string, Task> => new Map(tasks.map((t) => [t.id, t]))

/** The task a note is linked to, if that task is still there (a deleted task's link reads as none). */
export function linkedTask(note: Note, tasks: Map<string, Task>): Task | null {
  return note.taskId ? (tasks.get(note.taskId) ?? null) : null
}

/** Code fences and horizontal rules: Markdown lines with no words of their own. */
const NOT_TEXT = /^\s*(`{3,}|~{3,}|([-*_])(\s*\2){2,}\s*$)/

/** A line of Markdown as plain text: no block marks (heading, list, quote), emphasis or link syntax. */
function plainLine(line: string): string {
  if (NOT_TEXT.test(line)) return ''
  return line
    .replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|>\s*|\d+[.)]\s+)/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .trim()
}

/** A note's name in lists: its title, else the first line of its body with words in it. */
export function noteHeading(note: Note): string {
  if (note.title) return note.title
  for (const line of note.body.split('\n')) {
    const text = plainLine(line)
    if (text) return text
  }
  return ''
}

/** The start of a note's body, as plain text on one line. */
export function noteSnippet(note: Note, max = 120): string {
  const text = note.body.split('\n').map(plainLine).filter(Boolean).join(' ').replace(/\s+/g, ' ')
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function inView(note: Note, tasks: Map<string, Task>, view: NoteView): boolean {
  if (view === 'pinned') return note.pinned
  if (view === 'linked') return linkedTask(note, tasks) !== null
  if (view === 'sticky') return note.kind === 'sticky'
  return true
}

/** How many notes each view holds, in one pass. */
export function viewCounts(notes: Note[], tasks: Map<string, Task>): Record<NoteView, number> {
  const counts = { all: 0, pinned: 0, linked: 0, sticky: 0 }
  for (const note of notes) for (const view of NOTE_VIEWS) if (inView(note, tasks, view)) counts[view]++
  return counts
}

/**
 * The notes in a view that match the search (title, body or linked task): pinned first, then by their
 * manual order, newest first (a new note's order is its creation time). Editing a note doesn't move it.
 */
export function visibleNotes(notes: Note[], tasks: Map<string, Task>, view: NoteView, query: string): Note[] {
  const q = query.trim().toLowerCase()
  return notes
    .filter((note) => {
      if (!inView(note, tasks, view)) return false
      if (!q) return true
      const task = linkedTask(note, tasks)
      return [note.title, note.body, task?.title ?? ''].some((text) => text.toLowerCase().includes(q))
    })
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.order - a.order || (a.id < b.id ? -1 : 1))
}

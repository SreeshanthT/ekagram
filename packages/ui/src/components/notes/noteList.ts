import type { Note, Task } from '@ekagram/contract'

// What the notes list shows: pure functions, so the rules are easy to test.

export type NoteView = 'all' | 'pinned' | 'linked' | 'sticky'

/** The task a note is linked to, if that task is still there (a deleted task's link reads as none). */
export function linkedTask(note: Note, tasks: Task[]): Task | null {
  return note.taskId ? (tasks.find((t) => t.id === note.taskId) ?? null) : null
}

/** A line of Markdown as plain text: no block marks (heading, list, quote), emphasis or link syntax. */
function plainLine(line: string): string {
  return line
    .replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|>\s*|\d+[.)]\s+)/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .trim()
}

/** A note's name in lists: its title, else the first line of its body without Markdown marks. */
export function noteHeading(note: Note): string {
  if (note.title) return note.title
  return plainLine(note.body.split('\n').find((l) => l.trim().length > 0) ?? '')
}

/** The start of a note's body, as plain text on one line. */
export function noteSnippet(note: Note, max = 120): string {
  const text = note.body.split('\n').map(plainLine).filter(Boolean).join(' ').replace(/\s+/g, ' ')
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** The notes in a view that match the search (title, body or linked task), pinned first, then the most
 *  recently edited. */
export function visibleNotes(notes: Note[], tasks: Task[], view: NoteView, query: string): Note[] {
  const q = query.trim().toLowerCase()
  return notes
    .filter((note) => {
      if (view === 'pinned' && !note.pinned) return false
      if (view === 'linked' && !linkedTask(note, tasks)) return false
      if (view === 'sticky' && note.kind !== 'sticky') return false
      if (!q) return true
      const task = linkedTask(note, tasks)
      return [note.title, note.body, task?.title ?? ''].some((text) => text.toLowerCase().includes(q))
    })
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
}

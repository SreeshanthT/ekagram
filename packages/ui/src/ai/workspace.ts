import type { CalendarEvent, Note, Project, Task } from '@ekagram/contract'
import { AI_ASSISTANT_WORKSPACE_MAX_LENGTH } from '@ekagram/contract/constants'

// What the assistant (#229, #230) is shown of the person's items with each message: a compact text,
// each item under a short handle instead of its id. The handles map back to records here, so an action
// can only ever touch an item that was shown, and ids never go to the model.
//
// A handle comes from the item's id (its kind's letter + a few characters of its hash), so it's the
// same in every message and on every device: what an earlier answer said about `tk3f9` still means
// the same task.

export type HandleTarget = { kind: 'task' | 'event' | 'note'; id: string }

export interface Workspace {
  text: string
  handles: Map<string, HandleTarget>
}

/** Shares of the workspace: the open note's text, events, other notes; tasks take the rest. */
const PROJECTS_MAX_LENGTH = 1500
const OPEN_NOTE_MAX_LENGTH = 3000
const EVENTS_MAX_LENGTH = 3000
const NOTES_MAX_LENGTH = 2000
/** Events shown: from a week ago to this far ahead (a series is shown once, whenever it started). */
const EVENTS_PAST_DAYS = 7
const EVENTS_AHEAD_DAYS = 60
const NOTES_SHOWN = 30
const NOTE_SNIPPET_LENGTH = 160

/** FNV-1a: a small, stable hash of an id. */
function hash(id: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193)
  return h >>> 0
}

/** The item's handle: its kind's letter and 4 characters of its id's hash, more if another item shown
 *  in the same workspace already has those. */
export function handleFor(kind: 't' | 'e' | 'n', id: string, taken: Set<string>): string {
  const digits = hash(id).toString(36).padStart(7, '0')
  for (let length = 4; length <= 6; length++) {
    const handle = `${kind}${digits.slice(0, length)}`
    if (!taken.has(handle)) return handle
  }
  // Practically never: the hash plus a counter.
  let n = 0
  while (taken.has(`${kind}${digits.slice(0, 5)}${n}`)) n++
  return `${kind}${digits.slice(0, 5)}${n}`
}

/** Most worth knowing first: priority, then what's due soonest (overdue first), then the rest. */
function byRelevance(a: Task, b: Task): number {
  if (a.priority !== b.priority) return a.priority ? -1 : 1
  return a.dueDate.localeCompare(b.dueDate) || a.order - b.order
}

const quote = (s: string) => `“${s.replace(/\s+/g, ' ').trim()}”`
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const weekday = (date: string) => WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]
const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** One line per task: its handle, title and what helps to act on it. */
export function taskLine(handle: string, task: Task, projects: Map<string, string>, today: string): string {
  const parts = [`${handle} ${quote(task.title)}`]
  parts.push(task.dueDate < today ? `due ${task.dueDate} (overdue)` : `due ${task.dueDate}`)
  if (task.priority) parts.push('priority')
  parts.push(`${task.completedPomodoros}/${task.estimatedPomodoros} pomodoros`)
  const project = task.projectId ? projects.get(task.projectId) : undefined
  if (project) parts.push(`project ${quote(project)}`)
  if (task.recurrence) parts.push(`repeats ${task.recurrence.type}`)
  if (task.subtasks.length) {
    const open = task.subtasks.filter((s) => !s.completed).map((s) => quote(s.title))
    parts.push(
      `subtasks ${task.subtasks.length - open.length}/${task.subtasks.length} done${open.length ? `, open: ${open.slice(0, 5).join(', ')}` : ''}`
    )
  }
  return parts.join(' · ')
}

/** How an event repeats, in words. */
function repeatWords(rrule: string): string {
  if (rrule.includes('BYDAY=MO,TU,WE,TH,FR') && rrule.includes('FREQ=WEEKLY')) return 'repeats weekdays'
  const freq = /FREQ=(\w+)/.exec(rrule)?.[1]?.toLowerCase() ?? 'regularly'
  return `repeats ${freq}`
}

/** One line per event: its handle, title, when, and whether it repeats. */
export function eventLine(handle: string, event: CalendarEvent): string {
  const day = event.start.slice(0, 10)
  const when = event.allDay
    ? `${weekday(day)} ${day} all day`
    : `${weekday(day)} ${day} ${event.start.slice(11, 16)}–${event.end.slice(11, 16)}`
  const parts = [`${handle} ${quote(event.title)}`, event.rrule ? `from ${when}` : when]
  if (event.rrule) parts.push(repeatWords(event.rrule))
  return parts.join(' · ')
}

/** One line per note: its handle, title and the start of it. */
export function noteLine(handle: string, note: Note): string {
  const snippet = note.body.replace(/\s+/g, ' ').trim().slice(0, NOTE_SNIPPET_LENGTH)
  return [
    `${handle} ${quote(note.title || 'Untitled')}`,
    ...(note.kind === 'sticky' ? ['sticky'] : []),
    ...(snippet ? [quote(snippet)] : [])
  ].join(' · ')
}

/** The lines that fit in `budget` characters, and how many didn't. */
function fit(lines: string[], budget: number): { shown: string[]; more: number } {
  const shown: string[] = []
  let used = 0
  for (const line of lines) {
    if (used + line.length + 1 > budget) break
    shown.push(line)
    used += line.length + 1
  }
  return { shown, more: lines.length - shown.length }
}

/**
 * The workspace for a message: the note being looked at (in full, as much as fits), open tasks (most
 * relevant first), events around now, recent notes and the project names, within the size the API
 * takes. What doesn't fit is left out (and said so).
 */
export function buildWorkspace({
  tasks,
  events = [],
  notes = [],
  projects,
  today,
  openNoteId = null,
  maxLength = AI_ASSISTANT_WORKSPACE_MAX_LENGTH
}: {
  tasks: Task[]
  events?: CalendarEvent[]
  notes?: Note[]
  projects: Project[]
  today: string
  openNoteId?: string | null
  maxLength?: number
}): Workspace {
  const handles = new Map<string, HandleTarget>()
  const handle = (kind: 'task' | 'event' | 'note', id: string) => {
    const h = handleFor(kind[0] as 't' | 'e' | 'n', id, new Set(handles.keys()))
    handles.set(h, { kind, id })
    return h
  }
  const sections: string[] = []
  let left = maxLength - 200

  // Projects (names only).
  const projectsFit = fit(
    projects.map((p) => quote(p.name)),
    PROJECTS_MAX_LENGTH
  )
  const projectsLine = projects.length
    ? `Projects: ${projectsFit.shown.join(', ')}${projectsFit.more ? ` (and ${projectsFit.more} more)` : ''}`
    : 'Projects: none'
  sections.push(projectsLine)
  left -= projectsLine.length

  // The note being looked at.
  const open = openNoteId ? notes.find((n) => n.id === openNoteId) : undefined
  if (open) {
    const h = handle('note', open.id)
    const body =
      open.body.length > OPEN_NOTE_MAX_LENGTH ? `${open.body.slice(0, OPEN_NOTE_MAX_LENGTH)}\n[…]` : open.body
    const text = `Open note (the one they're looking at; "this note" means it): ${h} ${quote(open.title || 'Untitled')}\n${body || '(empty)'}`
    sections.push(text)
    left -= text.length
  }

  // Events around now; a series once.
  const from = addDays(today, -EVENTS_PAST_DAYS)
  const until = addDays(today, EVENTS_AHEAD_DAYS)
  const shownEvents = events
    .filter(
      (e) => e.recurringEventId === null && (e.rrule || (e.start.slice(0, 10) >= from && e.start.slice(0, 10) <= until))
    )
    .sort((a, b) => a.start.localeCompare(b.start))
  const eventLines = fit(
    shownEvents.map((e) => eventLine(handleFor('e', e.id, new Set()), e)),
    Math.min(EVENTS_MAX_LENGTH, left / 3)
  )
  const eventHandles = eventLines.shown.map((_, i) => handle('event', shownEvents[i].id))
  const events_ = eventLines.shown.map((line, i) => line.replace(/^\S+/, eventHandles[i]))
  const eventsText = [
    'Events:',
    ...(events_.length ? events_ : ['none']),
    ...(eventLines.more ? [`(and ${eventLines.more} more not shown)`] : [])
  ].join('\n')
  left -= eventsText.length

  // Recent notes (the open one is shown above).
  const recentNotes = notes
    .filter((n) => n.id !== open?.id)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, NOTES_SHOWN)
  const noteLines = fit(
    recentNotes.map((n) => noteLine(handleFor('n', n.id, new Set()), n)),
    Math.min(NOTES_MAX_LENGTH, left / 2)
  )
  const noteHandles = noteLines.shown.map((_, i) => handle('note', recentNotes[i].id))
  const notes_ = noteLines.shown.map((line, i) => line.replace(/^\S+/, noteHandles[i]))
  const notesText = [
    'Notes (most recent first):',
    ...(notes_.length ? notes_ : ['none']),
    ...(notes.length - (open ? 1 : 0) > notes_.length ? ['(older notes not shown)'] : [])
  ].join('\n')
  left -= notesText.length

  // Open tasks: the rest of the room.
  const projectNames = new Map(projects.map((p) => [p.id, p.name]))
  const openTasks = tasks.filter((t) => !t.completed).sort(byRelevance)
  const taskLines: string[] = []
  for (const task of openTasks) {
    const h = handleFor('t', task.id, new Set(handles.keys()))
    const line = taskLine(h, task, projectNames, today)
    if (line.length + 1 > left) break
    handles.set(h, { kind: 'task', id: task.id })
    taskLines.push(line)
    left -= line.length + 1
  }
  const more = openTasks.length - taskLines.length
  sections.push(
    [
      'Open tasks:',
      ...(taskLines.length ? taskLines : ['none']),
      ...(more > 0 ? [`(and ${more} more not shown)`] : [])
    ].join('\n')
  )
  sections.push(eventsText, notesText)
  return { text: sections.join('\n\n'), handles }
}

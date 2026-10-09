import type { CalendarEvent, Note, Project, Task } from '@ekagram/contract'
import { AI_ASSISTANT_WORKSPACE_MAX_LENGTH } from '@ekagram/contract/constants'
import { addDaysToIso, instantToWallTime, wallTimeToInstant } from '@ekagram/core'

// What the assistant (#229, #230) is shown of the person's items with each message: a compact text,
// each item under a short handle instead of its id. The handles map back to records here, so an action
// can only ever touch an item that was shown, and ids never go to the model.
//
// A handle comes from the item's id (its kind's letter + a few characters of its hash), so it's the
// same in every message and on every device: what an earlier answer said about `tk3f9` still means
// the same task. Event times are shown in the person's own zone, as their calendar shows them.

export type HandleTarget = { kind: 'task' | 'event' | 'note'; id: string }

export interface Workspace {
  text: string
  handles: Map<string, HandleTarget>
}

/** Shares of the workspace: project names, the open note's text, events, other notes; tasks take the
 *  rest. */
const PROJECTS_MAX_LENGTH = 1500
const OPEN_NOTE_MAX_LENGTH = 3000
const EVENTS_MAX_LENGTH = 3000
const NOTES_MAX_LENGTH = 2000
/** One-off events shown: from a week ago to this far ahead. Repeating ones: those still going. */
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
export function handleFor(kind: 't' | 'e' | 'n', id: string, taken: { has(handle: string): boolean }): string {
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

/** A timed event's start and end as wall times in `zone` (the person's), whatever zone it's kept in. */
export function inZone(event: CalendarEvent, zone: string): { start: string; end: string } {
  if (event.allDay || event.timeZone === zone) return { start: event.start, end: event.end }
  const convert = (wall: string) => instantToWallTime(wallTimeToInstant(wall, event.timeZone), zone).slice(0, 16)
  return { start: convert(event.start), end: convert(event.end) }
}

/** How an event repeats, in words. */
function repeatWords(rrule: string): string {
  if (rrule.includes('BYDAY=MO,TU,WE,TH,FR') && rrule.includes('FREQ=WEEKLY')) return 'repeats weekdays'
  const freq = /FREQ=(\w+)/.exec(rrule)?.[1]?.toLowerCase() ?? 'regularly'
  return `repeats ${freq}`
}

/** One line per event: its handle, title, when (in the person's zone), and whether it repeats. */
export function eventLine(handle: string, event: CalendarEvent, zone: string): string {
  const { start, end } = inZone(event, zone)
  const day = start.slice(0, 10)
  const when = event.allDay
    ? `${weekday(day)} ${day} all day`
    : `${weekday(day)} ${day} ${start.slice(11, 16)}–${end.slice(11, 16)}`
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

/** Whether a series is still going at `from` (its UNTIL, if any, not before it). */
function stillGoing(rrule: string, from: string): boolean {
  const until = /UNTIL=(\d{4})(\d{2})(\d{2})/.exec(rrule)
  return !until || `${until[1]}-${until[2]}-${until[3]}` >= from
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
  timeZone = 'UTC',
  openNoteId = null,
  maxLength = AI_ASSISTANT_WORKSPACE_MAX_LENGTH
}: {
  tasks: Task[]
  events?: CalendarEvent[]
  notes?: Note[]
  projects: Project[]
  today: string
  /** The person's zone: event times are shown in it. */
  timeZone?: string
  openNoteId?: string | null
  maxLength?: number
}): Workspace {
  const handles = new Map<string, HandleTarget>()
  let left = maxLength - 200

  /** Lines for these records (most relevant first) that fit `budget`, each under its handle. */
  function section<T extends { id: string }>(
    kind: HandleTarget['kind'],
    records: T[],
    line: (handle: string, record: T) => string,
    budget: number
  ): { lines: string[]; more: number } {
    const lines: string[] = []
    let used = 0
    for (const record of records) {
      const handle = handleFor(kind[0] as 't' | 'e' | 'n', record.id, handles)
      const text = line(handle, record)
      if (used + text.length + 1 > budget) break
      handles.set(handle, { kind, id: record.id })
      lines.push(text)
      used += text.length + 1
    }
    left -= used
    return { lines, more: records.length - lines.length }
  }
  const block = (title: string, { lines, more }: { lines: string[]; more: number }, moreText: string) =>
    [title, ...(lines.length ? lines : ['none']), ...(more > 0 ? [moreText.replace('N', String(more))] : [])].join('\n')

  // Project names.
  const names: string[] = []
  for (const p of projects) {
    if (names.join(', ').length + p.name.length + 4 > PROJECTS_MAX_LENGTH) break
    names.push(quote(p.name))
  }
  const projectsText = projects.length
    ? `Projects: ${names.join(', ')}${projects.length > names.length ? ` (and ${projects.length - names.length} more)` : ''}`
    : 'Projects: none'
  left -= projectsText.length

  // The note being looked at, in full (as much as fits).
  const open = openNoteId ? notes.find((n) => n.id === openNoteId) : undefined
  let openText = ''
  if (open) {
    const h = handleFor('n', open.id, handles)
    handles.set(h, { kind: 'note', id: open.id })
    const body =
      open.body.length > OPEN_NOTE_MAX_LENGTH ? `${open.body.slice(0, OPEN_NOTE_MAX_LENGTH)}\n[…]` : open.body
    openText = `Open note (the one they're looking at; "this note" means it): ${h} ${quote(open.title || 'Untitled')}\n${body || '(empty)'}`
    left -= openText.length
  }

  // Events: upcoming one-offs first, then repeating ones still going, then the past week's.
  const from = addDaysToIso(today, -EVENTS_PAST_DAYS)
  const until = addDaysToIso(today, EVENTS_AHEAD_DAYS)
  const day = (e: CalendarEvent) => inZone(e, timeZone).start.slice(0, 10)
  const own = events.filter((e) => e.recurringEventId === null)
  const upcoming = own.filter((e) => !e.rrule && day(e) >= today && day(e) <= until)
  const repeating = own.filter((e) => e.rrule && stillGoing(e.rrule, today))
  const recent = own.filter((e) => !e.rrule && day(e) >= from && day(e) < today)
  const byStart = (a: CalendarEvent, b: CalendarEvent) => a.start.localeCompare(b.start)
  const eventsText = block(
    'Events (times in their zone):',
    section(
      'event',
      [...upcoming.sort(byStart), ...repeating.sort(byStart), ...recent.sort(byStart)],
      (h, e) => eventLine(h, e, timeZone),
      Math.min(EVENTS_MAX_LENGTH, left / 3)
    ),
    '(and N more not shown)'
  )

  // Recent notes (the open one is shown above).
  const others = notes
    .filter((n) => n.id !== open?.id)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, NOTES_SHOWN)
  const notesText = block(
    'Notes (most recent first):',
    section('note', others, noteLine, Math.min(NOTES_MAX_LENGTH, left / 2)),
    '(and N more not shown)'
  )

  // Open tasks: the rest of the room.
  const projectNames = new Map(projects.map((p) => [p.id, p.name]))
  const tasksText = block(
    'Open tasks:',
    section(
      'task',
      tasks.filter((t) => !t.completed).sort(byRelevance),
      (h, t) => taskLine(h, t, projectNames, today),
      left
    ),
    '(and N more not shown)'
  )

  return {
    text: [projectsText, ...(openText ? [openText] : []), tasksText, eventsText, notesText].join('\n\n'),
    handles
  }
}

import type { CalendarEvent, FocusSession, Note, Project, Task } from '@ekagram/contract'

// Exports of tasks and focus history as CSV and JSON, the same in every app (desktop files, web
// downloads). Pure: no I/O.

function csvEscape(value: unknown): string {
  let str = value === null || value === undefined ? '' : String(value)
  // Text a spreadsheet would run as a formula (=, +, -, @, or a leading tab or CR) is shown as text:
  // a task title must never execute when the export is opened (OWASP's CSV injection advice).
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(str)) str = `'${str}`
  return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str
}

function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers, ...rows].map((row) => row.map(csvEscape).join(',')).join('\n')
}

const TASK_HEADERS = [
  'id',
  'title',
  'notes',
  'dueDate',
  'completed',
  'createdAt',
  'completedAt',
  'estimatedPomodoros',
  'completedPomodoros',
  'priority',
  'project',
  'recurrence',
  'subtasksDone'
]

export function tasksToCsv(tasks: Task[], projects: Project[]): string {
  const nameById = new Map(projects.map((p) => [p.id, p.name]))
  const rows = tasks.map((t) => [
    t.id,
    t.title,
    t.notes ?? '',
    t.dueDate,
    t.completed,
    t.createdAt,
    t.completedAt ?? '',
    t.estimatedPomodoros,
    t.completedPomodoros,
    t.priority,
    t.projectId ? (nameById.get(t.projectId) ?? '') : '',
    // The rule as JSON (an object would print as [object Object]); blank if it doesn't repeat.
    t.recurrence ? JSON.stringify(t.recurrence) : '',
    `${t.subtasks.filter((s) => s.completed).length}/${t.subtasks.length}`
  ])
  return toCsv(TASK_HEADERS, rows)
}

const SESSION_HEADERS = ['id', 'taskId', 'taskTitle', 'startedAt', 'durationSeconds', 'eventId']

/** taskTitle is blank if the session's task was later hard-deleted (not just soft-deleted). */
export function sessionsToCsv(sessions: FocusSession[], tasks: Task[]): string {
  const titleById = new Map(tasks.map((t) => [t.id, t.title]))
  const rows = sessions.map((s) => [
    s.id,
    s.taskId ?? '',
    s.taskId ? (titleById.get(s.taskId) ?? '') : '',
    s.startedAt,
    s.durationSeconds,
    s.eventId ?? ''
  ])
  return toCsv(SESSION_HEADERS, rows)
}

/** What the JSON export holds. */
export interface ExportData {
  tasks: Task[]
  sessions: FocusSession[]
  projects: Project[]
  /** Notes and sticky notes (#140). */
  notes: Note[]
  /** Calendar events, as stored: series, one-off events and overrides (#141). */
  events: CalendarEvent[]
}

export function dataToJson({ tasks, sessions, projects, notes, events }: ExportData): string {
  return JSON.stringify({ exportedAt: new Date().toISOString(), tasks, sessions, projects, notes, events }, null, 2)
}

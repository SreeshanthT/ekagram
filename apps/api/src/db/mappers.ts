import type { CalendarEvent, FocusSession, Note, Project, SavedFilter, Task } from '@ekagram/contract'
import type { events, focusSessions, notes, projects, savedFilters, tasks } from './schema'

// Conversions between database rows and contract entities. Timestamps are Date in the database layer
// and ISO strings in the contract; tombstone and sync columns never leave this layer.

type TaskRow = typeof tasks.$inferSelect
type ProjectRow = typeof projects.$inferSelect
type FocusSessionRow = typeof focusSessions.$inferSelect
type SavedFilterRow = typeof savedFilters.$inferSelect

const iso = (d: Date) => d.toISOString()
const isoOrNull = (d: Date | null) => (d ? d.toISOString() : null)
const dateOrNull = (s: string | null) => (s ? new Date(s) : null)

export function taskFromRow(row: TaskRow): Task {
  return {
    id: row.id,
    title: row.title,
    ...(row.notes !== null ? { notes: row.notes } : {}),
    dueDate: row.dueDate,
    completed: row.completed,
    createdAt: iso(row.createdAt),
    completedAt: isoOrNull(row.completedAt),
    estimatedPomodoros: row.estimatedPomodoros,
    completedPomodoros: row.completedPomodoros,
    priority: row.priority,
    subtasks: row.subtasks,
    recurrence: row.recurrence ?? null,
    projectId: row.projectId,
    tags: row.tags,
    order: row.sortOrder,
    updatedAt: iso(row.updatedAt)
  }
}

export function taskToRow(userId: string, task: Task): typeof tasks.$inferInsert {
  return {
    userId,
    id: task.id,
    title: task.title,
    notes: task.notes ?? null,
    dueDate: task.dueDate,
    completed: task.completed,
    createdAt: new Date(task.createdAt),
    completedAt: dateOrNull(task.completedAt),
    estimatedPomodoros: task.estimatedPomodoros,
    completedPomodoros: task.completedPomodoros,
    priority: task.priority,
    subtasks: task.subtasks,
    recurrence: task.recurrence,
    projectId: task.projectId,
    tags: task.tags,
    sortOrder: task.order,
    updatedAt: new Date(task.updatedAt)
  }
}

export function projectFromRow(row: ProjectRow): Project {
  return { id: row.id, name: row.name, color: row.color, createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt) }
}

export function projectToRow(userId: string, project: Project): typeof projects.$inferInsert {
  return {
    userId,
    id: project.id,
    name: project.name,
    color: project.color,
    createdAt: new Date(project.createdAt),
    updatedAt: new Date(project.updatedAt)
  }
}

export function focusSessionFromRow(row: FocusSessionRow): FocusSession {
  return {
    id: row.id,
    taskId: row.taskId,
    eventId: row.eventId,
    startedAt: iso(row.startedAt),
    durationSeconds: row.durationSeconds,
    updatedAt: iso(row.updatedAt)
  }
}

export function focusSessionToRow(userId: string, session: FocusSession): typeof focusSessions.$inferInsert {
  return {
    userId,
    id: session.id,
    taskId: session.taskId,
    eventId: session.eventId ?? null,
    startedAt: new Date(session.startedAt),
    durationSeconds: session.durationSeconds,
    updatedAt: new Date(session.updatedAt)
  }
}

export function savedFilterFromRow(row: SavedFilterRow): SavedFilter {
  return { id: row.id, name: row.name, tags: row.tags, updatedAt: iso(row.updatedAt) }
}

export function savedFilterToRow(
  userId: string,
  filter: SavedFilter,
  createdAt: Date = new Date(filter.updatedAt)
): typeof savedFilters.$inferInsert {
  return {
    userId,
    id: filter.id,
    name: filter.name,
    tags: filter.tags,
    createdAt,
    updatedAt: new Date(filter.updatedAt)
  }
}

type NoteRow = typeof notes.$inferSelect

export function noteFromRow(row: NoteRow): Note {
  return {
    id: row.id,
    kind: row.kind === 'sticky' ? 'sticky' : 'note',
    title: row.title,
    body: row.body,
    color: row.color,
    pinned: row.pinned,
    taskId: row.taskId,
    eventId: row.eventId,
    order: row.sortOrder,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt)
  }
}

export function noteToRow(userId: string, note: Note): typeof notes.$inferInsert {
  return {
    userId,
    id: note.id,
    kind: note.kind,
    title: note.title,
    body: note.body,
    color: note.color,
    pinned: note.pinned,
    taskId: note.taskId,
    eventId: note.eventId,
    sortOrder: note.order,
    createdAt: new Date(note.createdAt),
    updatedAt: new Date(note.updatedAt)
  }
}

type EventRow = typeof events.$inferSelect

export function eventFromRow(row: EventRow): CalendarEvent {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    allDay: row.allDay,
    start: row.start,
    end: row.end,
    timeZone: row.timeZone,
    rrule: row.rrule,
    exdates: row.exdates,
    recurringEventId: row.recurringEventId,
    originalStart: row.originalStart,
    reminders: row.reminders,
    color: row.color,
    projectId: row.projectId,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt)
  }
}

export function eventToRow(userId: string, event: CalendarEvent): typeof events.$inferInsert {
  return {
    userId,
    id: event.id,
    title: event.title,
    notes: event.notes,
    allDay: event.allDay,
    start: event.start,
    end: event.end,
    timeZone: event.timeZone,
    rrule: event.rrule,
    exdates: event.exdates,
    recurringEventId: event.recurringEventId,
    originalStart: event.originalStart,
    reminders: event.reminders,
    color: event.color,
    projectId: event.projectId,
    createdAt: new Date(event.createdAt),
    updatedAt: new Date(event.updatedAt)
  }
}

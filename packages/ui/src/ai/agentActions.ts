import type {
  AiAction,
  CalendarEvent,
  EventUpdate,
  NewEvent,
  NewNote,
  NewTask,
  Note,
  NoteUpdate,
  Project,
  Task,
  TaskUpdate
} from '@ekagram/contract'
import { NOTE_BODY_MAX_LENGTH } from '@ekagram/contract/constants'
import { parseClockTime, resolveRelativeDay } from '@ekagram/contract/relative-day'
import type { HandleTarget } from './workspace'

// The assistant's actions (#229, #230) in the app: what each one would do to which task, event or
// note, and doing it - only when the person applies it - with a way to undo it. The stores do the
// work, so a change made this way saves and syncs like one made by hand. The stores toast their own
// failures rather than throw, so each change is read back: only one that landed counts as done (and
// can be undone).

/** What the actions need from the stores (their own functions), and a way to read each record as
 *  the store has it now. */
export interface StoreOps {
  addTasks(inputs: NewTask[]): Promise<Task[]>
  updateTask(id: string, updates: TaskUpdate): Promise<void>
  toggleComplete(id: string): Promise<void>
  removeTask(id: string): Promise<Task | undefined>
  restoreTask(id: string): Promise<void>
  purgeTask(id: string): Promise<void>
  getTask(id: string): Task | undefined

  addEvent(input: NewEvent): Promise<CalendarEvent | null>
  updateEvent(id: string, updates: EventUpdate): Promise<boolean>
  removeEvent(id: string): Promise<void>
  restoreEvent(id: string): Promise<boolean>
  getEvent(id: string): CalendarEvent | undefined

  addNote(input: NewNote): Promise<Note | null>
  updateNote(id: string, updates: NoteUpdate): Promise<void>
  removeNote(id: string): Promise<void>
  restoreNote(id: string): Promise<boolean>
  getNote(id: string): Note | undefined
}

export interface ActionContext {
  handles: Map<string, HandleTarget>
  tasks: Task[]
  events: CalendarEvent[]
  notes: Note[]
  projects: Project[]
  today: string
  /** The person's zone: new events are in it. */
  timeZone: string
}

/** Why an action can't be applied: its item isn't there (any more); completing a repeating task is
 *  left to the task list (it makes its next occurrence, which undo can't remove); a repeating event's
 *  days are changed in the calendar (its rule names them). */
export type NotApplicable = 'not_found' | 'repeating' | 'repeating_event_day'

/** An action as the app understands it: what it's about, or why it can't be applied. */
export type Resolved =
  | ({ ok: true; action: AiAction } & Partial<{ task: Task; event: CalendarEvent; note: Note }>)
  | { ok: false; action: AiAction; reason: NotApplicable }

// ---- days and times

/** "YYYY-MM-DDTHH:mm" as minutes, and back (wall time, no zone: arithmetic only). */
const toMinutes = (local: string) => Date.parse(`${local}:00Z`) / 60_000
const fromMinutes = (minutes: number) => new Date(minutes * 60_000).toISOString().slice(0, 16)
const addDays = (date: string, days: number) => fromMinutes(toMinutes(`${date}T00:00`) + days * 1440).slice(0, 10)

/** An action with its days and times worked out from the person's words ("tomorrow", "next monday",
 *  "5pm"). `unclearDay`: words for a day or time it couldn't work out, for the card to ask about. */
export function withDates(action: AiAction, today: string): { action: AiAction; unclearDay?: string } {
  const next = { ...action } as Record<string, unknown>
  const unclear: string[] = []
  for (const key of ['dueDate', 'date'] as const) {
    if (typeof next[key] !== 'string') continue
    const date = resolveRelativeDay(next[key] as string, today)
    if (!date) unclear.push(next[key] as string)
    next[key] = date ?? undefined
  }
  for (const key of ['start', 'end'] as const) {
    if (typeof next[key] !== 'string') continue
    const time = parseClockTime(next[key] as string)
    if (!time) unclear.push(next[key] as string)
    next[key] = time ?? undefined
  }
  return { action: next as AiAction, ...(unclear.length ? { unclearDay: unclear.join(', ') } : {}) }
}

/** A change without what wouldn't change (the model sometimes repeats a field as it is). */
export function withoutNoOps(action: AiAction, record: object | undefined): AiAction {
  if (!record || !action.type.startsWith('update_')) return action
  const values = record as Record<string, unknown>
  const same = (k: string, v: unknown) => v !== undefined && (values[k] ?? '') === v
  return Object.fromEntries(
    Object.entries(action).filter(([k, v]) => k === 'type' || k === 'ref' || k === 'append' || !same(k, v))
  ) as AiAction
}

export function resolveAction(action: AiAction, ctx: ActionContext): Resolved {
  if (!('ref' in action)) return { ok: true, action }
  const target = ctx.handles.get(action.ref)
  const kind = action.type.split('_')[1]
  if (!target || target.kind !== kind) return { ok: false, action, reason: 'not_found' }
  if (target.kind === 'task') {
    const task = ctx.tasks.find((t) => t.id === target.id)
    if (!task) return { ok: false, action, reason: 'not_found' }
    if (action.type === 'update_task' && action.completed && !task.completed && task.recurrence) {
      return { ok: false, action, reason: 'repeating' }
    }
    return { ok: true, action: withoutNoOps(action, task), task }
  }
  if (target.kind === 'event') {
    const event = ctx.events.find((e) => e.id === target.id)
    if (!event) return { ok: false, action, reason: 'not_found' }
    if (action.type === 'update_event' && event.rrule && action.date && action.date !== event.start.slice(0, 10)) {
      return { ok: false, action, reason: 'repeating_event_day' }
    }
    return { ok: true, action: withoutNoOps(action, { ...event, date: event.start.slice(0, 10) }), event }
  }
  const note = ctx.notes.find((n) => n.id === target.id)
  return note ? { ok: true, action: withoutNoOps(action, note), note } : { ok: false, action, reason: 'not_found' }
}

/** Whether an action, as edited on its card, can be applied (a title can't be emptied, an event
 *  needs its day, a note change needs something to change). */
export function canApply(resolved: Resolved): boolean {
  if (!resolved.ok) return false
  const { action } = resolved
  switch (action.type) {
    case 'create_task':
      return action.title.trim() !== ''
    case 'update_task':
    case 'update_event':
      return action.title === undefined || action.title.trim() !== ''
    case 'create_event':
      return action.title.trim() !== '' && !!action.date
    case 'create_note':
      return action.title.trim() !== '' || action.body.trim() !== ''
    case 'update_note':
      return action.title !== undefined || action.body !== undefined || !!action.append?.trim()
    default:
      return true
  }
}

/** A project named by the model, matched to one of the person's (case and spacing aside). */
export function projectNamed(name: string | undefined, projects: Project[]): string | null {
  if (!name) return null
  const wanted = name.trim().toLowerCase()
  return projects.find((p) => p.name.trim().toLowerCase() === wanted)?.id ?? null
}

/** The new task a create_task makes (due today unless it says otherwise). */
export function newTaskFrom(action: Extract<AiAction, { type: 'create_task' }>, ctx: ActionContext): NewTask {
  return {
    title: action.title.trim(),
    dueDate: action.dueDate ?? ctx.today,
    ...(action.estimatedPomodoros ? { estimatedPomodoros: action.estimatedPomodoros } : {}),
    ...(action.priority !== undefined ? { priority: action.priority } : {}),
    ...(action.notes?.trim() ? { notes: action.notes.trim() } : {}),
    ...(action.subtasks?.length
      ? { subtasks: action.subtasks.map((title) => ({ id: crypto.randomUUID(), title, completed: false })) }
      : {}),
    projectId: projectNamed(action.project, ctx.projects)
  }
}

/** An update_task's field changes (completing is separate: it goes through toggleComplete). */
export function taskChanges(action: Extract<AiAction, { type: 'update_task' }>): TaskUpdate {
  const { title, dueDate, priority, estimatedPomodoros, notes } = action
  return Object.fromEntries(
    Object.entries({ title: title?.trim(), dueDate, priority, estimatedPomodoros, notes }).filter(
      ([, v]) => v !== undefined
    )
  ) as TaskUpdate
}

const WEEKDAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

/** The rule for a repeat word, starting on `date`. */
export function ruleFor(repeat: 'daily' | 'weekdays' | 'weekly' | 'monthly', date: string): string {
  switch (repeat) {
    case 'daily':
      return 'FREQ=DAILY'
    case 'weekdays':
      return 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'
    case 'weekly':
      return `FREQ=WEEKLY;BYDAY=${WEEKDAY_CODES[new Date(`${date}T00:00:00Z`).getUTCDay()]}`
    case 'monthly':
      return `FREQ=MONTHLY;BYMONTHDAY=${Number(date.slice(8, 10))}`
  }
}

/** A start and end on `date`: all day (to the next day, exclusive), or from `start` to `end` (the
 *  next day if it's not after the start; an hour if there's no end). */
function times(date: string, start: string | undefined, end: string | undefined, allDay: boolean) {
  if (allDay || !start) return { allDay: true, start: date, end: addDays(date, 1) }
  const from = `${date}T${start}`
  const to = end ? (end > start ? `${date}T${end}` : `${addDays(date, 1)}T${end}`) : fromMinutes(toMinutes(from) + 60)
  return { allDay: false, start: from, end: to }
}

/** The new event a create_event makes, in the person's zone. */
export function newEventFrom(action: Extract<AiAction, { type: 'create_event' }>, ctx: ActionContext): NewEvent {
  const date = action.date ?? ctx.today
  return {
    title: action.title.trim(),
    ...times(date, action.start, action.end, action.allDay ?? false),
    timeZone: ctx.timeZone,
    ...(action.repeat ? { rrule: ruleFor(action.repeat, date) } : {}),
    ...(action.reminderMinutes !== undefined ? { reminders: [action.reminderMinutes] } : {}),
    ...(action.notes?.trim() ? { notes: action.notes.trim() } : {})
  }
}

/** An update_event's changes to an event: a new day or start keeps its length; all day or not. */
export function eventChanges(action: Extract<AiAction, { type: 'update_event' }>, event: CalendarEvent): EventUpdate {
  const changes: EventUpdate = {}
  if (action.title !== undefined) changes.title = action.title.trim()
  const moved = action.date !== undefined || action.start !== undefined || action.end !== undefined
  if (!moved && action.allDay === undefined) return changes
  const date = action.date ?? event.start.slice(0, 10)
  const allDay = action.allDay ?? (event.allDay && action.start === undefined)
  if (allDay) {
    const days = event.allDay
      ? Math.max(1, (toMinutes(`${event.end}T00:00`) - toMinutes(`${event.start}T00:00`)) / 1440)
      : 1
    return { ...changes, allDay: true, start: date, end: addDays(date, days) }
  }
  const start = action.start ?? (event.allDay ? '09:00' : event.start.slice(11, 16))
  const from = `${date}T${start}`
  if (action.end) return { ...changes, ...times(date, start, action.end, false) }
  const length = event.allDay ? 60 : toMinutes(event.end) - toMinutes(event.start)
  return { ...changes, allDay: false, start: from, end: fromMinutes(toMinutes(from) + length) }
}

/** A note's changes: a new title or body, or more added to the end. */
export function noteChanges(action: Extract<AiAction, { type: 'update_note' }>, note: Note): NoteUpdate {
  const changes: NoteUpdate = {}
  if (action.title !== undefined && action.title.trim() !== note.title) changes.title = action.title.trim()
  let body = action.body ?? note.body
  if (action.append?.trim()) body = `${body.trimEnd()}${body.trim() ? '\n\n' : ''}${action.append.trim()}`
  if (body !== note.body) changes.body = body.slice(0, NOTE_BODY_MAX_LENGTH)
  return changes
}

/** Whether a record now has these values (a change that landed). */
const has = (record: object | undefined, values: object) =>
  !!record && Object.entries(values).every(([k, v]) => ((record as Record<string, unknown>)[k] ?? '') === (v ?? ''))
/** What these fields were, to put back. */
const previously = (record: object, changes: object) =>
  Object.fromEntries(
    Object.keys(changes).map((k) => [k, (record as Record<string, unknown>)[k] ?? (k === 'notes' ? '' : null)])
  )

export type Undo = () => Promise<void>

/** What applying an action did: how to undo it, and for a task's delete, how to make it final
 *  (purge) once undo is no longer offered. Null: it didn't happen. */
export interface Applied {
  undo: Undo
  finalize?: () => Promise<void>
}

export async function applyAction(resolved: Resolved, ctx: ActionContext, ops: StoreOps): Promise<Applied | null> {
  if (!canApply(resolved) || !resolved.ok) return null
  const { action } = resolved
  switch (action.type) {
    case 'create_task': {
      const [created] = await ops.addTasks([newTaskFrom(action, ctx)])
      if (!created) return null
      return {
        undo: async () => {
          if (await ops.removeTask(created.id)) await ops.purgeTask(created.id)
        }
      }
    }
    case 'update_task': {
      const task = ops.getTask(resolved.task!.id)
      if (!task) return null
      const changes = taskChanges(action)
      const before = previously(task, changes) as TaskUpdate
      if (Object.keys(changes).length) {
        await ops.updateTask(task.id, changes)
        if (!has(ops.getTask(task.id), changes)) return null
      }
      const toggled = action.completed !== undefined && action.completed !== task.completed
      if (toggled) {
        await ops.toggleComplete(task.id)
        if (ops.getTask(task.id)?.completed !== action.completed) {
          // Half done: put the fields back, so it's all or nothing.
          if (Object.keys(before).length) await ops.updateTask(task.id, before)
          return null
        }
      }
      return {
        undo: async () => {
          if (toggled) await ops.toggleComplete(task.id)
          if (Object.keys(before).length) await ops.updateTask(task.id, before)
        }
      }
    }
    case 'delete_task': {
      const task = resolved.task!
      if (!(await ops.removeTask(task.id))) return null
      return {
        undo: async () => {
          await ops.restoreTask(task.id)
        },
        finalize: () => ops.purgeTask(task.id)
      }
    }
    case 'create_event': {
      const created = await ops.addEvent(newEventFrom(action, ctx))
      if (!created) return null
      return { undo: () => ops.removeEvent(created.id) }
    }
    case 'update_event': {
      const event = ops.getEvent(resolved.event!.id)
      if (!event) return null
      const changes = eventChanges(action, event)
      if (!Object.keys(changes).length) return null
      const before = previously(event, changes) as EventUpdate
      if (!(await ops.updateEvent(event.id, changes)) || !has(ops.getEvent(event.id), changes)) return null
      return {
        undo: async () => {
          await ops.updateEvent(event.id, before)
        }
      }
    }
    case 'delete_event': {
      const event = resolved.event!
      await ops.removeEvent(event.id)
      if (ops.getEvent(event.id)) return null
      return {
        undo: async () => {
          await ops.restoreEvent(event.id)
        }
      }
    }
    case 'create_note': {
      const created = await ops.addNote({ kind: 'note', title: action.title.trim(), body: action.body })
      if (!created) return null
      return { undo: () => ops.removeNote(created.id) }
    }
    case 'update_note': {
      const note = ops.getNote(resolved.note!.id)
      if (!note) return null
      const changes = noteChanges(action, note)
      if (!Object.keys(changes).length) return null
      const before = previously(note, changes) as NoteUpdate
      await ops.updateNote(note.id, changes)
      if (!has(ops.getNote(note.id), changes)) return null
      return { undo: () => ops.updateNote(note.id, before) }
    }
    case 'delete_note': {
      const note = resolved.note!
      await ops.removeNote(note.id)
      if (ops.getNote(note.id)) return null
      return {
        undo: async () => {
          await ops.restoreNote(note.id)
        }
      }
    }
  }
}

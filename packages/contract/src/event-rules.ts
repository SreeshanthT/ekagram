import {
  EVENT_EXDATES_MAX,
  EVENT_NOTES_MAX_LENGTH,
  EVENT_REMINDER_MAX_MINUTES,
  EVENT_REMINDERS_MAX,
  EVENT_TITLE_MAX_LENGTH,
  HEX_COLOR_PATTERN
} from './constants'

// The rules a calendar event (#141) must keep, without zod, so the web app can check events before it
// stores them without bundling the schema library (as with ./constants and ./limits). The zod schema
// in ./event uses these same functions: one set of rules, everywhere.

/** An event's fields, as the rules see them. */
export interface EventLike {
  id: string
  title: string
  notes: string
  allDay: boolean
  start: string
  end: string
  timeZone: string
  rrule: string | null
  exdates: string[]
  recurringEventId: string | null
  originalStart: string | null
  reminders: number[]
  color: string | null
  projectId: string | null
}

/** The fields an edit may change, in storage order: the one list every store uses. */
export const EVENT_FIELDS = [
  'title',
  'notes',
  'allDay',
  'start',
  'end',
  'timeZone',
  'rrule',
  'exdates',
  'recurringEventId',
  'originalStart',
  'reminders',
  'color',
  'projectId'
] as const satisfies readonly (keyof EventLike)[]

/** An event with its text fields trimmed as the schema trims them (title and ids), so every store
 *  keeps the same copy. */
export function normalizeEvent<T extends EventLike>(e: T): T {
  const trim = (v: string | null) => (typeof v === 'string' ? v.trim() : v)
  return {
    ...e,
    title: typeof e.title === 'string' ? e.title.trim() : e.title,
    recurringEventId: trim(e.recurringEventId),
    projectId: trim(e.projectId)
  }
}

/** An event as stored: its fields and when it was made and last changed. */
export interface EventRecord extends EventLike {
  createdAt: string
  updatedAt: string
}

/** What creating an event takes; the rest starts at its default. */
export type NewEventInput = Pick<EventLike, 'title' | 'allDay' | 'start' | 'end' | 'timeZone'> &
  Partial<Omit<EventLike, 'id' | 'title' | 'allDay' | 'start' | 'end' | 'timeZone'>>

/** The whole event a new one makes, defaults filled in (check it with eventProblems before storing). */
export function newEventRecord(input: NewEventInput, id: string, at: string): EventRecord {
  return {
    id,
    title: input.title,
    notes: input.notes ?? '',
    allDay: input.allDay,
    start: input.start,
    end: input.end,
    timeZone: input.timeZone,
    rrule: input.rrule ?? null,
    exdates: input.exdates ?? [],
    recurringEventId: input.recurringEventId ?? null,
    originalStart: input.originalStart ?? null,
    reminders: input.reminders ?? [],
    color: input.color ?? null,
    projectId: input.projectId ?? null,
    createdAt: at,
    updatedAt: at
  }
}

export interface EventProblem {
  /** The field, as a dotted path ("exdates.2"). */
  path: string
  message: string
}

/** A real calendar date, "YYYY-MM-DD" (no 2026-02-30). */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

/** A wall-clock time with no zone, to the minute: "YYYY-MM-DDTHH:mm", and real. */
export function isLocalDateTime(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false
  return isIsoDate(value.slice(0, 10)) && Number(value.slice(11, 13)) < 24 && Number(value.slice(14, 16)) < 60
}

/** Whether this runtime knows the IANA time zone (every supported browser and Node do, fully). */
export function isTimeZone(value: string): boolean {
  // An IANA name as written ("Europe/London", "America/Argentina/Buenos_Aires", "Etc/GMT+5", "UTC"),
  // not an offset ("+05:30") or another spelling ("europe/london") an engine might also accept.
  if (!value || value.length > 64 || !/^(UTC|[A-Z][A-Za-z_]+(\/[A-Z0-9][A-Za-z0-9_+-]*)+)$/.test(value)) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

/** The RRULE parts Ekagram repeats events by (an RFC 5545 subset: what calendars use day to day). */
const RRULE_PARTS: Record<string, RegExp> = {
  FREQ: /^(DAILY|WEEKLY|MONTHLY|YEARLY)$/,
  INTERVAL: /^[1-9]\d{0,2}$/,
  COUNT: /^[1-9]\d{0,3}$/,
  UNTIL: /^\d{8}(T\d{6}Z?)?$/,
  // A weekday, optionally with its n-th (or n-th last) place: up to 5 in a month, 53 in a year. A sign
  // needs a number after it.
  BYDAY:
    /^(([+-]?([1-9]|[1-4]\d|5[0-3]))?(MO|TU|WE|TH|FR|SA|SU))(,([+-]?([1-9]|[1-4]\d|5[0-3]))?(MO|TU|WE|TH|FR|SA|SU))*$/,
  BYMONTHDAY: /^-?([1-9]|[12]\d|3[01])(,-?([1-9]|[12]\d|3[01]))*$/,
  BYMONTH: /^([1-9]|1[0-2])(,([1-9]|1[0-2]))*$/,
  BYSETPOS: /^-?[1-5](,-?[1-5])*$/,
  WKST: /^(MO|TU|WE|TH|FR|SA|SU)$/
}

/** What's wrong with an RRULE value (without its "RRULE:" prefix), or null. */
export function rruleProblem(rule: string): string | null {
  if (rule.length > 300) return 'too long'
  const parts = new Map<string, string>()
  for (const part of rule.split(';')) {
    const [key, value, extra] = part.split('=')
    if (extra !== undefined || !key || !value) return `bad part "${part}"`
    const pattern = RRULE_PARTS[key]
    if (!pattern) return `unsupported part ${key}`
    if (parts.has(key)) return `${key} given twice`
    if (!pattern.test(value)) return `bad ${key} "${value}"`
    parts.set(key, value)
  }
  if (!parts.has('FREQ')) return 'FREQ is required'
  if (parts.has('COUNT') && parts.has('UNTIL')) return 'COUNT and UNTIL together'
  return null
}

const isId = (v: unknown) => typeof v === 'string' && v.trim().length > 0 && v.length <= 200

/** Field by field: types, lengths, zones, rules. */
export function eventFieldProblems(e: EventLike): EventProblem[] {
  const problems: EventProblem[] = []
  const add = (path: string, message: string) => problems.push({ path, message })
  if (!isId(e.id)) add('id', 'must be an id')
  if (typeof e.title !== 'string' || !e.title.trim() || e.title.trim().length > EVENT_TITLE_MAX_LENGTH) {
    add('title', `must be 1 to ${EVENT_TITLE_MAX_LENGTH} characters`)
  }
  if (typeof e.notes !== 'string' || e.notes.length > EVENT_NOTES_MAX_LENGTH) {
    add('notes', `must be at most ${EVENT_NOTES_MAX_LENGTH} characters`)
  }
  if (typeof e.allDay !== 'boolean') add('allDay', 'must be true or false')
  if (typeof e.timeZone !== 'string' || !isTimeZone(e.timeZone)) {
    add('timeZone', 'must be an IANA time zone, e.g. Europe/London')
  }
  if (e.rrule !== null) {
    const problem = typeof e.rrule === 'string' ? rruleProblem(e.rrule) : 'not text'
    if (problem) add('rrule', `invalid RRULE: ${problem}`)
  }
  if (!Array.isArray(e.exdates) || e.exdates.length > EVENT_EXDATES_MAX) {
    add('exdates', `must be a list of at most ${EVENT_EXDATES_MAX}`)
  }
  if (e.recurringEventId !== null && !isId(e.recurringEventId)) add('recurringEventId', 'must be an id')
  const reminderOk = (m: unknown) =>
    typeof m === 'number' && Number.isInteger(m) && m >= 0 && m <= EVENT_REMINDER_MAX_MINUTES
  if (!Array.isArray(e.reminders) || e.reminders.length > EVENT_REMINDERS_MAX || !e.reminders.every(reminderOk)) {
    add('reminders', `must be at most ${EVENT_REMINDERS_MAX} whole minutes, each up to ${EVENT_REMINDER_MAX_MINUTES}`)
  }
  if (e.color !== null && !(typeof e.color === 'string' && HEX_COLOR_PATTERN.test(e.color))) {
    add('color', 'must be a 6-digit hex color')
  }
  if (e.projectId !== null && !isId(e.projectId)) add('projectId', 'must be an id')
  return problems
}

/** The rules between fields: times in the event's form and in order, overrides whole, reminders distinct. */
export function eventCrossProblems(e: EventLike): EventProblem[] {
  const problems: EventProblem[] = []
  const add = (path: string, message: string) => problems.push({ path, message })
  const isTime = e.allDay ? isIsoDate : isLocalDateTime
  const form = e.allDay ? 'a date (YYYY-MM-DD)' : 'a local date and time (YYYY-MM-DDTHH:mm)'
  const at = (path: string, value: unknown) => {
    if (typeof value !== 'string' || !isTime(value)) add(path, `must be ${form}`)
  }
  at('start', e.start)
  at('end', e.end)
  if (Array.isArray(e.exdates)) e.exdates.forEach((d, i) => at(`exdates.${i}`, d))
  // The occurrence an override replaces is in the series' form, which may differ from the override's
  // own (one occurrence of an all-day series moved to 9:00): either form will do.
  if (e.originalStart !== null && !(isIsoDate(e.originalStart) || isLocalDateTime(e.originalStart))) {
    add('originalStart', 'must be a date (YYYY-MM-DD) or a local date and time (YYYY-MM-DDTHH:mm)')
  }
  if (e.allDay ? e.end <= e.start : e.end < e.start) {
    add('end', e.allDay ? 'must be after start' : 'must not be before start')
  }
  if ((e.recurringEventId === null) !== (e.originalStart === null)) {
    add('originalStart', 'an override needs both recurringEventId and originalStart')
  }
  if (e.recurringEventId !== null && e.rrule !== null) add('rrule', 'an override does not repeat')
  if (Array.isArray(e.reminders) && new Set(e.reminders).size !== e.reminders.length) {
    add('reminders', 'must not repeat a reminder')
  }
  return problems
}

/** Everything wrong with an event (none: it may be stored and synced). */
export function eventProblems(e: EventLike): EventProblem[] {
  return [...eventFieldProblems(e), ...eventCrossProblems(e)]
}

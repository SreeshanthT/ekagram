import { createHash } from 'node:crypto'
import {
  EVENT_EXDATES_MAX,
  EVENT_NOTES_MAX_LENGTH,
  EVENT_REMINDER_MAX_MINUTES,
  EVENT_REMINDERS_MAX,
  EVENT_TITLE_MAX_LENGTH,
  TASK_TITLE_MAX_LENGTH,
  eventProblems,
  isTimeZone,
  rruleProblem,
  type CalendarEvent,
  type Task
} from '@ekagram/contract'
import { addDaysToIso, instantToWallTime, wallTimeToInstant } from '@ekagram/core'
import type { GoogleEvent, GoogleTime } from './googleCalendar'

// Ekagram events and tasks as Google events, and back (#146). Times: Ekagram keeps a wall time and a
// zone (RFC 5545), as Google does, so a weekly 9:00 stays 9:00 across daylight-saving changes. Both
// keep a repeating event's changed occurrences on their own (Ekagram's overrides are Google's
// exceptions, by the occurrence's original start) and its removed ones as EXDATEs.

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

/** The Google id for a record Ekagram puts in Google: the same every time, so sending it again (after
 *  reconnecting, or a retry) finds the event already there instead of making another. Google ids are
 *  base32hex (0-9, a-v), which hex is part of. */
export const googleIdFor = (kind: 'event' | 'task', localId: string) => `ek${sha256(`${kind}:${localId}`).slice(0, 30)}`

/** The Ekagram id for an event that came from Google: also the same every time, so importing it again
 *  can't duplicate it. */
export function localIdFor(googleId: string): string {
  const h = sha256(`google:${googleId}`)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}

const compact = (value: string) => value.replace(/[-:]/g, '')

/** Google's id for one occurrence of a repeating event: the series' id and the occurrence's original
 *  start (UTC for a timed event, the date for an all-day one). */
export function instanceId(
  seriesGoogleId: string,
  series: Pick<CalendarEvent, 'allDay' | 'timeZone'>,
  originalStart: string
) {
  if (series.allDay) return `${seriesGoogleId}_${compact(originalStart)}`
  const utc = new Date(wallTimeToInstant(originalStart, series.timeZone)).toISOString()
  return `${seriesGoogleId}_${compact(utc.slice(0, 19))}Z`
}

const googleTime = (allDay: boolean, value: string, timeZone: string): GoogleTime =>
  allDay ? { date: value } : { dateTime: `${value}:00`, timeZone }

/** An Ekagram event as a Google event body. An override needs its series (and the series' Google id). */
export function eventToGoogle(
  event: CalendarEvent,
  series?: { googleId: string; event: CalendarEvent }
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    summary: event.title,
    description: event.notes,
    start: googleTime(event.allDay, event.start, event.timeZone),
    end: googleTime(event.allDay, event.end, event.timeZone),
    reminders: { useDefault: false, overrides: event.reminders.map((minutes) => ({ method: 'popup', minutes })) },
    extendedProperties: { private: { ekagramId: event.id } }
  }
  if (event.rrule) {
    body.recurrence = [
      `RRULE:${event.rrule}`,
      ...event.exdates.map((ex) =>
        event.allDay ? `EXDATE;VALUE=DATE:${compact(ex)}` : `EXDATE;TZID=${event.timeZone}:${compact(ex)}00`
      )
    ]
  }
  if (series && event.originalStart) {
    body.recurringEventId = series.googleId
    // The original start is in the series' own form already.
    body.originalStartTime = googleTime(series.event.allDay, event.originalStart, series.event.timeZone)
  }
  return body
}

export interface FromGoogleContext {
  /** The calendar's zone, for times that carry none. */
  calendarZone: string
  /** What "use the calendar's default reminders" means. */
  defaultReminders: number[]
  /** The record as Ekagram has it, if it does: what Google doesn't hold (colour, project) is kept. */
  existing: CalendarEvent | null
  /** For an occurrence changed on its own: its series as Ekagram has it. */
  series: CalendarEvent | null
  now: string
}

export type FromGoogle = { ok: true; event: CalendarEvent } | { ok: false; reason: string }

const DAY_RE = /^\d{8}$/
const TIME_RE = /^(\d{8})T(\d{6})(Z?)$/

const dateOf = (basic: string) => `${basic.slice(0, 4)}-${basic.slice(4, 6)}-${basic.slice(6, 8)}`
const wallOf = (basic: string) => {
  const [, day, time] = TIME_RE.exec(basic)!
  return `${dateOf(day)}T${time.slice(0, 2)}:${time.slice(2, 4)}`
}

/** A Google time as Ekagram's: a date, or a wall time in `zone`. */
function fromGoogleTime(time: GoogleTime | undefined, allDay: boolean, zone: string): string | null {
  if (!time) return null
  if (allDay)
    return time.date ?? (time.dateTime ? instantToWallTime(Date.parse(time.dateTime), zone).slice(0, 10) : null)
  if (!time.dateTime) return null
  // With an offset (Google's usual): an instant. Without: already a wall time in its own zone.
  if (/(Z|[+-]\d\d:\d\d)$/.test(time.dateTime)) return instantToWallTime(Date.parse(time.dateTime), zone)
  const wall = time.dateTime.slice(0, 16)
  const own = time.timeZone && isTimeZone(time.timeZone) ? time.timeZone : zone
  return own === zone ? wall : instantToWallTime(wallTimeToInstant(wall, own), zone)
}

/** Where an occurrence of `series` originally started (Google's originalStartTime), in the series' form. */
export const originalStartIn = (series: Pick<CalendarEvent, 'allDay' | 'timeZone'>, time: GoogleTime | undefined) =>
  fromGoogleTime(time, series.allDay, series.timeZone)

/** EXDATE lines as Ekagram's exdates (in the event's own form), or null if one can't be read. */
function readExdates(lines: string[], allDay: boolean, zone: string): string[] | null {
  const out: string[] = []
  for (const line of lines) {
    const [head, list = ''] = line.split(/:(.*)/s)
    const tzid = /TZID=([^;:]+)/.exec(head)?.[1]
    for (const value of list.split(',').filter(Boolean)) {
      if (DAY_RE.test(value)) {
        out.push(allDay ? dateOf(value) : `${dateOf(value)}T00:00`)
        continue
      }
      const m = TIME_RE.exec(value)
      if (!m) return null
      if (allDay) {
        out.push(dateOf(m[1]))
        continue
      }
      const wall = wallOf(value)
      const ms = m[3] ? Date.parse(`${wall}:00Z`) : tzid && isTimeZone(tzid) ? wallTimeToInstant(wall, tzid) : null
      out.push(ms === null ? wall : instantToWallTime(ms, zone))
    }
  }
  return out
}

function remindersOf(item: GoogleEvent, defaults: number[]): number[] {
  const minutes = item.reminders?.useDefault
    ? defaults
    : (item.reminders?.overrides ?? []).map((o) => o.minutes).filter((m): m is number => typeof m === 'number')
  return [...new Set(minutes.filter((m) => Number.isInteger(m) && m >= 0 && m <= EVENT_REMINDER_MAX_MINUTES))]
    .sort((a, b) => a - b)
    .slice(0, EVENT_REMINDERS_MAX)
}

/** A Google event (not cancelled) as an Ekagram event, or why it can't be one. */
export function eventFromGoogle(id: string, item: GoogleEvent, ctx: FromGoogleContext): FromGoogle {
  const allDay = item.start?.date !== undefined
  const series = ctx.series
  const zoneOf = (z: string | undefined) => (z && isTimeZone(z) ? z : null)
  const timeZone =
    (series && !series.allDay ? series.timeZone : null) ??
    zoneOf(item.start?.timeZone) ??
    zoneOf(ctx.calendarZone) ??
    'UTC'

  const start = fromGoogleTime(item.start, allDay, timeZone)
  const end = fromGoogleTime(item.end, allDay, timeZone) ?? (start && allDay ? addDaysToIso(start, 1) : start)
  if (!start || !end) return { ok: false, reason: 'no start' }

  let rrule: string | null = null
  let exdates: string[] = []
  if (item.recurrence?.length && !item.recurringEventId) {
    const rules = item.recurrence.filter((l) => l.startsWith('RRULE:'))
    if (rules.length !== 1 || item.recurrence.some((l) => /^(RDATE|EXRULE)/.test(l))) {
      return { ok: false, reason: 'unsupported repeat' }
    }
    rrule = rules[0].slice('RRULE:'.length)
    if (rruleProblem(rrule)) return { ok: false, reason: 'unsupported repeat' }
    const read = readExdates(
      item.recurrence.filter((l) => l.startsWith('EXDATE')),
      allDay,
      timeZone
    )
    if (!read) return { ok: false, reason: 'unreadable EXDATE' }
    exdates = [...new Set(read)].slice(-EVENT_EXDATES_MAX)
  }

  let recurringEventId: string | null = null
  let originalStart: string | null = null
  if (item.recurringEventId) {
    if (!series) return { ok: false, reason: 'series not synced' }
    recurringEventId = series.id
    originalStart = fromGoogleTime(item.originalStartTime, series.allDay, series.timeZone)
    if (!originalStart) return { ok: false, reason: 'no original start' }
  }

  const existing = ctx.existing
  const event: CalendarEvent = {
    id,
    title: (item.summary ?? '').trim().slice(0, EVENT_TITLE_MAX_LENGTH).trim() || '(No title)',
    notes: (item.description ?? '').slice(0, EVENT_NOTES_MAX_LENGTH),
    allDay,
    start,
    end: end < start ? start : end,
    timeZone,
    rrule,
    exdates,
    recurringEventId,
    originalStart,
    reminders: remindersOf(item, ctx.defaultReminders),
    color: existing?.color ?? null,
    projectId: existing?.projectId ?? null,
    createdAt: existing?.createdAt ?? item.created ?? ctx.now,
    updatedAt: item.updated ?? ctx.now
  }
  const problems = eventProblems(event)
  return problems.length ? { ok: false, reason: problems[0].message } : { ok: true, event }
}

/** A task (with a due date) as an all-day event in the tasks calendar: free time, no reminders. */
export function taskToGoogle(task: Task): Record<string, unknown> {
  return {
    summary: task.title,
    description: task.notes ?? '',
    start: { date: task.dueDate },
    end: { date: addDaysToIso(task.dueDate, 1) },
    transparency: 'transparent',
    reminders: { useDefault: false, overrides: [] },
    extendedProperties: { private: { ekagramTaskId: task.id } }
  }
}

/** What a change on Google means for the task: a new title, or a move to another day. */
export function taskFromGoogle(item: GoogleEvent, task: Task, calendarZone: string): Task {
  const title = (item.summary ?? '').trim().slice(0, TASK_TITLE_MAX_LENGTH).trim() || task.title
  const dueDate = fromGoogleTime(item.start, true, isTimeZone(calendarZone) ? calendarZone : 'UTC') ?? task.dueDate
  return { ...task, title, dueDate }
}

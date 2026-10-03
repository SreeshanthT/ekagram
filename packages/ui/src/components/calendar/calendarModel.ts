import type { CalendarEvent, EventUpdate, NewEvent } from '@ekagram/contract'
import {
  addDaysToIso,
  addMonthsToIso,
  dateStartInstant,
  instantToWallTime,
  utcFieldsToWallTime,
  wallTimeToUtcFields,
  type Occurrence
} from '@ekagram/core'

// The calendar's rules (#143), as pure functions: which days a view shows, where events sit in a day,
// the repeat editor's choices as an RRULE, and what a change to one occurrence does to its series.

const DAY = 86_400_000
const MINUTE = 60_000

export type CalendarView = 'month' | 'week' | 'day' | 'agenda'

/** The zone this device shows the calendar in. */
export const viewerZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

// ---- dates (YYYY-MM-DD) as calendar values

const dayMs = (date: string) => wallTimeToUtcFields(`${date}T00:00`)
/** Whole days onward (core's calendar arithmetic). */
export const addDays = (date: string, n: number): string => addDaysToIso(date, n)
export const daysBetween = (from: string, to: string): number => Math.round((dayMs(to) - dayMs(from)) / DAY)
/** Monday 0 … Sunday 6. */
export const weekdayOf = (date: string): number => (new Date(dayMs(date)).getUTCDay() + 6) % 7
export const startOfWeek = (date: string): string => addDays(date, -weekdayOf(date))
export const startOfMonth = (date: string): string => `${date.slice(0, 7)}-01`
/** The first of the month `n` months on. */
export const addMonths = (date: string, n: number): string => addMonthsToIso(startOfMonth(date), n)
/** The date an instant falls on in a zone. */
export const dateIn = (ms: number, zone: string): string => instantToWallTime(ms, zone).slice(0, 10)
/** Minutes after midnight of an instant's wall time in a zone. */
export const minutesIn = (ms: number, zone: string): number => {
  const wall = instantToWallTime(ms, zone)
  return Number(wall.slice(11, 13)) * 60 + Number(wall.slice(14, 16))
}

/** The days a view shows, first to last. A month shows whole weeks (Monday first) around it. */
export function viewDays(view: CalendarView, anchor: string): string[] {
  const span = (first: string, count: number) => Array.from({ length: count }, (_, i) => addDays(first, i))
  switch (view) {
    case 'day':
      return [anchor]
    case 'week':
      return span(startOfWeek(anchor), 7)
    case 'month': {
      const first = startOfWeek(startOfMonth(anchor))
      const last = addDays(startOfWeek(addDays(addMonths(anchor, 1), -1)), 6)
      return span(first, daysBetween(first, last) + 1)
    }
    case 'agenda':
      return span(anchor, 30)
  }
}

/** The view's days as instants in the viewer's zone: [first midnight, the midnight after the last). */
export function viewRange(days: string[], zone: string): { from: number; to: number } {
  return {
    from: dateStartInstant(days[0], zone),
    to: dateStartInstant(addDays(days[days.length - 1], 1), zone)
  }
}

/** Where the anchor moves to for "previous" / "next". */
export function stepAnchor(view: CalendarView, anchor: string, direction: -1 | 1): string {
  if (view === 'month') return addMonths(anchor, direction)
  if (view === 'week') return addDays(anchor, 7 * direction)
  if (view === 'agenda') return addDays(anchor, 30 * direction)
  return addDays(anchor, direction)
}

/** The occurrences on a day in the viewer's zone. */
export function onDay(occurrences: Occurrence[], date: string, zone: string): Occurrence[] {
  const from = dateStartInstant(date, zone)
  const to = dateStartInstant(addDays(date, 1), zone)
  return occurrences.filter((o) => o.startMs < to && (o.endMs > from || (o.endMs === o.startMs && o.startMs >= from)))
}

export interface Placed {
  occurrence: Occurrence
  /** Minutes from the day's midnight, clipped to the day. */
  top: number
  height: number
  /** Side by side with the events it overlaps: its column, of how many. */
  column: number
  columns: number
}

/** Timed occurrences laid out in one day's column: overlapping ones side by side, each group as
 *  narrow as it needs. Short events get a minimum height so they can be read and grabbed. */
export interface FocusBlock {
  id: string
  startMs: number
  endMs: number
  label: string
  color: string | null
}

/** Where completed focus sessions (#145) sit in a day's column, by clock time like the events, cut at
 *  the day's edges; a short session is still drawn tall enough to see. */
export function layoutFocus(
  blocks: FocusBlock[],
  date: string,
  zone: string,
  minHeight = 4
): { block: FocusBlock; top: number; height: number }[] {
  const dayStart = dateStartInstant(date, zone)
  const dayEnd = dateStartInstant(addDays(date, 1), zone)
  return blocks
    .filter((b) => b.startMs < dayEnd && b.endMs > dayStart)
    .map((block) => {
      const top = Math.min(block.startMs <= dayStart ? 0 : minutesIn(block.startMs, zone), 24 * 60 - minHeight)
      const bottom = block.endMs >= dayEnd ? 24 * 60 : minutesIn(block.endMs, zone)
      return { block, top, height: Math.max(minHeight, bottom - top) }
    })
}

export function layoutDay(occurrences: Occurrence[], date: string, zone: string, minHeight = 20): Placed[] {
  const dayStart = dateStartInstant(date, zone)
  const dayEnd = dateStartInstant(addDays(date, 1), zone)
  // By clock time, as the grid's hours are labelled: on a day the clocks change, 10:00 is still drawn
  // at the 10:00 line (however many real minutes after midnight it is).
  const items = occurrences
    .filter((o) => !o.allDay)
    .map((occurrence) => {
      const top = occurrence.startMs <= dayStart ? 0 : minutesIn(occurrence.startMs, zone)
      const bottom = occurrence.endMs >= dayEnd ? 24 * 60 : minutesIn(occurrence.endMs, zone)
      return { occurrence, top, height: Math.max(minHeight, bottom - top), column: 0, columns: 1 }
    })
    .sort((a, b) => a.top - b.top || b.height - a.height)

  // Groups of events that overlap one another (directly or through others) share a set of columns.
  let group: Placed[] = []
  let groupEnd = -1
  const finish = () => {
    const columns = Math.max(1, ...group.map((p) => p.column + 1))
    for (const p of group) p.columns = columns
    group = []
  }
  for (const item of items) {
    if (item.top >= groupEnd && group.length > 0) finish()
    const taken = new Set(group.filter((p) => p.top + p.height > item.top).map((p) => p.column))
    let column = 0
    while (taken.has(column)) column++
    item.column = column
    group.push(item)
    groupEnd = Math.max(groupEnd, item.top + item.height)
  }
  finish()
  return items
}

// ---- the repeat editor

export type RepeatFrequency = 'none' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'

export interface RepeatForm {
  frequency: RepeatFrequency
  interval: number
  /** WEEKLY: the weekdays (Monday 0 … Sunday 6). */
  weekdays: number[]
  /** MONTHLY: on the start's day of the month, or on its n-th weekday ("the 2nd Tuesday"). */
  monthly: 'dayOfMonth' | 'weekdayOfMonth'
  ends: 'never' | 'on' | 'after'
  /** ends 'on': the last date; ends 'after': how many times. */
  until: string
  count: number
}

const CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']

/** Which of the month's weekdays a date is: 1…4, or -1 for the last (so "the last Friday" stays last). */
export function weekdayPlace(date: string): number {
  const day = Number(date.slice(8, 10))
  const nth = Math.ceil(day / 7)
  const daysInMonth = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate()
  return day + 7 > daysInMonth ? -1 : nth
}

export function defaultRepeat(start: string): RepeatForm {
  return {
    frequency: 'none',
    interval: 1,
    weekdays: [weekdayOf(start)],
    monthly: 'dayOfMonth',
    ends: 'never',
    until: addMonths(start.slice(0, 10), 3),
    count: 10
  }
}

/** The repeat editor's state for an event's RRULE (and its start), or the default for none. */
export function repeatFromRule(rrule: string | null, start: string): RepeatForm {
  const form = defaultRepeat(start.slice(0, 10))
  if (!rrule) return form
  const parts = new Map(rrule.split(';').map((p) => p.split('=') as [string, string]))
  form.frequency = (parts.get('FREQ') as RepeatFrequency) ?? 'none'
  form.interval = Number(parts.get('INTERVAL') ?? 1)
  const byDay = parts.get('BYDAY')
  if (form.frequency === 'WEEKLY' && byDay) form.weekdays = byDay.split(',').map((d) => CODES.indexOf(d.slice(-2)))
  if (form.frequency === 'MONTHLY' && byDay) form.monthly = 'weekdayOfMonth'
  if (parts.has('COUNT')) {
    form.ends = 'after'
    form.count = Number(parts.get('COUNT'))
  } else if (parts.has('UNTIL')) {
    const u = parts.get('UNTIL')!
    form.ends = 'on'
    form.until = `${u.slice(0, 4)}-${u.slice(4, 6)}-${u.slice(6, 8)}`
  }
  return form
}

/** Whether the repeat editor can show a rule as it is (a rule made elsewhere may use parts it doesn't
 *  offer: then it's kept unless the user replaces it). */
export function isEditableRule(rrule: string | null, start: string): boolean {
  if (rrule === null) return true
  return ruleFromRepeat(repeatFromRule(rrule, start), start) === rrule
}

/** The RRULE for the repeat editor's choices (and the event's start), or null for no repeat. */
export function ruleFromRepeat(form: RepeatForm, start: string): string | null {
  if (form.frequency === 'none') return null
  const date = start.slice(0, 10)
  const parts = [`FREQ=${form.frequency}`]
  if (form.interval > 1) parts.push(`INTERVAL=${Math.min(999, Math.round(form.interval))}`)
  if (form.frequency === 'WEEKLY') {
    const days = [...new Set(form.weekdays.length > 0 ? form.weekdays : [weekdayOf(date)])].sort()
    parts.push(`BYDAY=${days.map((d) => CODES[d]).join(',')}`)
  }
  if (form.frequency === 'MONTHLY') {
    parts.push(
      form.monthly === 'weekdayOfMonth'
        ? `BYDAY=${weekdayPlace(date)}${CODES[weekdayOf(date)]}`
        : `BYMONTHDAY=${Number(date.slice(8, 10))}`
    )
  }
  if (form.ends === 'after') parts.push(`COUNT=${Math.max(1, Math.min(9999, Math.round(form.count)))}`)
  if (form.ends === 'on') parts.push(`UNTIL=${form.until.replace(/-/g, '')}`)
  return parts.join(';')
}

// ---- changing one occurrence of a repeating event

/** Where an occurrence's change goes: the occurrence only (an override, or a removal), or the series. */
export type EditScope = 'this' | 'all'

export type EditStep =
  | { kind: 'update'; id: string; updates: EventUpdate }
  | { kind: 'create'; input: NewEvent }
  | { kind: 'delete'; id: string }

/** Whether an occurrence belongs to a repeating series (and so a change needs a scope). */
export const isRecurring = (o: Occurrence): boolean => o.seriesId !== null

/** The wall-time shift between two times of the same form, in minutes (or days for dates). */
function shiftOf(from: string, to: string): number {
  return (wallTimeToUtcFields(to) - wallTimeToUtcFields(from)) / MINUTE
}
const shiftTime = (time: string, minutes: number, allDay: boolean) =>
  allDay
    ? utcFieldsToWallTime(wallTimeToUtcFields(`${time}T00:00`) + minutes * MINUTE).slice(0, 10)
    : utcFieldsToWallTime(wallTimeToUtcFields(time) + minutes * MINUTE)

/** A rule moved by whole days: weekdays (and a single day of the month) move with it. */
function shiftRule(rrule: string, days: number): string {
  if (days % 7 === 0 && !rrule.includes('BYMONTHDAY')) return rrule
  return rrule
    .split(';')
    .map((part) => {
      const [key, value] = part.split('=')
      if (key === 'BYDAY') {
        return `BYDAY=${value
          .split(',')
          .map((d) => `${d.slice(0, -2)}${CODES[(((CODES.indexOf(d.slice(-2)) + days) % 7) + 7) % 7]}`)
          .join(',')}`
      }
      if (key === 'BYMONTHDAY' && !value.includes(',')) {
        const day = Number(value) + days
        return day >= 1 && day <= 28 ? `BYMONTHDAY=${day}` : part
      }
      return part
    })
    .join(';')
}

/** The fields of a change other than times and the repeat (which belong to one record or the other). */
function sharedFields(changes: EventUpdate): EventUpdate {
  const out: EventUpdate = { ...changes }
  delete out.start
  delete out.end
  delete out.allDay
  delete out.rrule
  return out
}

/**
 * The steps that change one occurrence: `changes` are the fields as the occurrence should end up
 * (start and end in the event's own form; rrule only if the repeat itself was changed). A one-off
 * event just changes. For an occurrence of a series: 'this' makes (or changes) an override for that
 * occurrence only; 'all' changes the series (moved by as much as this occurrence moved, its
 * exclusions and overrides moving with it). `overrides` are the series' overrides.
 */
export function planChange(
  occurrence: Occurrence,
  series: CalendarEvent | null,
  overrides: CalendarEvent[],
  changes: EventUpdate,
  scope: EditScope
): EditStep[] {
  const event = occurrence.event
  if (!isRecurring(occurrence) || !series) return [{ kind: 'update', id: event.id, updates: changes }]
  if (event.id !== series.id) {
    // Already an override. 'this' changes it; 'all' gives the series the shared fields (and the
    // repeat, if changed), and this occurrence the whole change, so what's on screen shows it.
    const own: EventUpdate = { ...changes }
    delete own.rrule
    if (scope === 'this') return [{ kind: 'update', id: event.id, updates: own }]
    const forSeries = sharedFields(changes)
    if (changes.rrule !== undefined) forSeries.rrule = changes.rrule
    const steps: EditStep[] = [{ kind: 'update', id: event.id, updates: own }]
    if (Object.keys(forSeries).length > 0) steps.unshift({ kind: 'update', id: series.id, updates: forSeries })
    return steps
  }
  const key = occurrence.occurrenceKey!
  if (scope === 'this') {
    const length = shiftOf(series.start, series.end)
    const start = changes.start ?? key
    const input: NewEvent = {
      title: changes.title ?? series.title,
      allDay: changes.allDay ?? series.allDay,
      start,
      end: changes.end ?? shiftTime(start, length, series.allDay),
      timeZone: changes.timeZone ?? series.timeZone,
      notes: changes.notes ?? series.notes,
      reminders: changes.reminders ?? series.reminders,
      color: changes.color !== undefined ? changes.color : series.color,
      projectId: changes.projectId !== undefined ? changes.projectId : series.projectId,
      recurringEventId: series.id,
      originalStart: key
    }
    return [{ kind: 'create', input }]
  }

  // 'all': the series changes, and the occurrence keys (exclusions, overrides) follow its times.
  const updates: EventUpdate = { ...changes }
  let rekey: ((key: string) => string) | null = null
  const toggled = changes.allDay !== undefined && changes.allDay !== series.allDay
  if (toggled && changes.start !== undefined && changes.end !== undefined) {
    // To or from all day: the series keeps its first date, with this occurrence's times and length.
    const firstDate = series.start.slice(0, 10)
    if (changes.allDay) {
      updates.start = firstDate
      updates.end = addDays(firstDate, Math.max(1, daysBetween(changes.start.slice(0, 10), changes.end.slice(0, 10))))
      rekey = (k) => k.slice(0, 10)
    } else {
      const time = changes.start.slice(10)
      updates.start = `${firstDate}${time}`
      updates.end = shiftTime(updates.start, shiftOf(changes.start, changes.end), false)
      rekey = (k) => `${k.slice(0, 10)}${time}`
    }
  } else if (changes.start !== undefined) {
    const moved = shiftOf(key, changes.start)
    const newLength =
      changes.end !== undefined ? shiftOf(changes.start, changes.end) : shiftOf(series.start, series.end)
    updates.start = shiftTime(series.start, moved, series.allDay)
    updates.end = shiftTime(updates.start, newLength, series.allDay)
    if (moved !== 0) rekey = (k) => shiftTime(k, moved, series.allDay)
    const days = series.allDay ? moved / (24 * 60) : Math.round(moved / (24 * 60))
    // A drag moves the weekdays with it; a repeat given with the change (from the form) is taken as is.
    if (changes.rrule === undefined && series.rrule && Number.isInteger(days) && days !== 0) {
      updates.rrule = shiftRule(series.rrule, days)
    }
  }
  const steps: EditStep[] = []
  if (rekey) {
    updates.exdates = series.exdates.map(rekey)
    for (const o of overrides) {
      if (o.originalStart !== null) {
        steps.push({ kind: 'update', id: o.id, updates: { originalStart: rekey(o.originalStart) } })
      }
    }
  }
  return [{ kind: 'update', id: series.id, updates }, ...steps]
}

/** The steps that delete an occurrence: 'this' removes it from its series (or deletes its override,
 *  which the stores turn into a removal); 'all' deletes the series and its overrides. */
export function planDelete(occurrence: Occurrence, series: CalendarEvent | null, scope: EditScope): EditStep[] {
  const event = occurrence.event
  if (!isRecurring(occurrence) || !series) return [{ kind: 'delete', id: event.id }]
  if (scope === 'all') return [{ kind: 'delete', id: series.id }]
  if (event.id !== series.id) return [{ kind: 'delete', id: event.id }]
  return [{ kind: 'update', id: series.id, updates: { exdates: [...series.exdates, occurrence.occurrenceKey!] } }]
}

/** An occurrence's start and end as the event keeps them, after a move by `minutes` (whole days for
 *  all-day events) and a change in length by `lengthMinutes`. */
export function movedTimes(occurrence: Occurrence, minutes: number, lengthMinutes = 0): { start: string; end: string } {
  const event = occurrence.event
  if (event.allDay) {
    const days = Math.round(minutes / (24 * 60))
    return { start: addDays(occurrence.startDate!, days), end: addDays(occurrence.endDate!, days) }
  }
  const start = instantToWallTime(occurrence.startMs + minutes * MINUTE, event.timeZone)
  const end = instantToWallTime(occurrence.endMs + (minutes + lengthMinutes) * MINUTE, event.timeZone)
  return { start, end: end < start ? start : end }
}

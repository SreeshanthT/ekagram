import type { CalendarEvent } from '@ekagram/contract'
import {
  dateStartInstant,
  instantToWallTime,
  utcFieldsToWallTime,
  wallTimeToInstant,
  wallTimeToUtcFields
} from './zoned-time'

// The occurrences of calendar events in a range (#142): one shared engine, so every client (and the
// Android port, through the golden fixtures) shows the same calendar.
//
// Repeats follow RFC 5545 for the RRULE subset events allow (FREQ DAILY/WEEKLY/MONTHLY/YEARLY with
// INTERVAL, COUNT, UNTIL, BYDAY, BYMONTHDAY, BYMONTH, BYSETPOS, WKST). Occurrences are worked out in
// the event's own wall time and zone, so a weekly 9:00 stays at 9:00 through daylight-saving changes;
// each is then placed at its instant. A series' exdates remove occurrences, and its overrides take
// the place of the occurrences they replace.

const DAY = 86_400_000
const MINUTE = 60_000
/** A runaway rule (or years of daily repeats) stops after this many periods. */
const MAX_PERIODS = 50_000

export interface OccurrenceRange {
  /** Instants (ms): occurrences overlapping [from, to) are returned. */
  from: number
  to: number
  /** The viewer's zone: where all-day events' days begin and end. */
  viewZone: string
}

export interface Occurrence {
  /** The record shown: the series itself, an override, or a one-off event. */
  event: CalendarEvent
  /** For a repeating series: the series' id and this occurrence's start in the series' own form
   *  (what exdates and an override's originalStart name). Null for a one-off event. */
  seriesId: string | null
  occurrenceKey: string | null
  allDay: boolean
  /** Instants (ms), end exclusive. All-day: midnight to midnight in the viewer's zone. */
  startMs: number
  endMs: number
  /** All-day only: the dates (end exclusive). */
  startDate: string | null
  endDate: string | null
}

// ---- dates as plain calendar values (ms at UTC midnight: arithmetic without zones)

type Day = number

const dayOf = (date: string): Day => wallTimeToUtcFields(`${date}T00:00`)
const dateOf = (day: Day): string => utcFieldsToWallTime(day).slice(0, 10)
const addDays = (day: Day, n: number): Day => day + n * DAY
/** Monday 0 … Sunday 6. */
const weekdayOf = (day: Day): number => (new Date(day).getUTCDay() + 6) % 7
const dayFrom = (y: number, m: number, d: number): Day => Date.UTC(y, m - 1, d)
const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate()

const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']

interface ByDay {
  weekday: number
  /** The n-th (1…5) or n-th last (-1…-5) in the month or year; 0 for every one. */
  nth: number
}

interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'
  interval: number
  count: number | null
  /** UNTIL as a date (inclusive), a wall time, or an instant (a "Z" time). */
  until: { kind: 'date'; day: Day } | { kind: 'wall'; wall: string } | { kind: 'instant'; ms: number } | null
  byDay: ByDay[]
  byMonthDay: number[]
  byMonth: number[]
  bySetPos: number[]
  wkst: number
}

function parseRule(rrule: string): Rule {
  const parts = new Map(rrule.split(';').map((p) => p.split('=') as [string, string]))
  const list = (key: string) => (parts.get(key) ? parts.get(key)!.split(',') : [])
  const untilText = parts.get('UNTIL')
  let until: Rule['until'] = null
  if (untilText) {
    const date = `${untilText.slice(0, 4)}-${untilText.slice(4, 6)}-${untilText.slice(6, 8)}`
    if (untilText.length === 8) until = { kind: 'date', day: dayOf(date) }
    else {
      const wall = `${date}T${untilText.slice(9, 11)}:${untilText.slice(11, 13)}`
      const seconds = Number(untilText.slice(13, 15))
      until = untilText.endsWith('Z')
        ? { kind: 'instant', ms: wallTimeToUtcFields(wall) + seconds * 1000 }
        : { kind: 'wall', wall }
    }
  }
  return {
    freq: parts.get('FREQ') as Rule['freq'],
    interval: Number(parts.get('INTERVAL') ?? 1),
    count: parts.has('COUNT') ? Number(parts.get('COUNT')) : null,
    until,
    byDay: list('BYDAY').map((d) => ({ weekday: WEEKDAYS.indexOf(d.slice(-2)), nth: Number(d.slice(0, -2) || 0) })),
    byMonthDay: list('BYMONTHDAY').map(Number),
    byMonth: list('BYMONTH').map(Number),
    bySetPos: list('BYSETPOS').map(Number),
    wkst: WEEKDAYS.indexOf(parts.get('WKST') ?? 'MO')
  }
}

/** Days of a month matching BYMONTHDAY (negative counts from the end); days that don't exist skip. */
function monthDays(y: number, m: number, byMonthDay: number[]): Day[] {
  const last = daysInMonth(y, m)
  return byMonthDay
    .map((n) => (n > 0 ? n : last + 1 + n))
    .filter((d) => d >= 1 && d <= last)
    .map((d) => dayFrom(y, m, d))
}

/** Days in [first, last] matching BYDAY: every such weekday, or the n-th / n-th last one in that span. */
function spanWeekdays(first: Day, last: Day, byDay: ByDay[]): Day[] {
  const out: Day[] = []
  for (const { weekday, nth } of byDay) {
    const matches: Day[] = []
    const firstMatch = addDays(first, (weekday - weekdayOf(first) + 7) % 7)
    for (let d = firstMatch; d <= last; d = addDays(d, 7)) matches.push(d)
    if (nth === 0) out.push(...matches)
    else {
      const pick = nth > 0 ? matches[nth - 1] : matches[matches.length + nth]
      if (pick !== undefined) out.push(pick)
    }
  }
  return out
}

const unique = (days: Day[]) => [...new Set(days)].sort((a, b) => a - b)

/** BYSETPOS: the n-th (or n-th last) of a period's candidates. */
function setPositions(days: Day[], bySetPos: number[]): Day[] {
  if (bySetPos.length === 0) return days
  return unique(bySetPos.map((n) => (n > 0 ? days[n - 1] : days[days.length + n])).filter((d) => d !== undefined))
}

/** One period of a rule (the i-th day/week/month/year from the first): where it begins, and its
 *  candidate days in order. */
function period(rule: Rule, first: Day, i: number): { begins: Day; days: Day[] } {
  const start = new Date(first)
  const y0 = start.getUTCFullYear()
  const m0 = start.getUTCMonth() + 1
  const d0 = start.getUTCDate()
  const inMonths = (days: Day[]) =>
    rule.byMonth.length === 0 ? days : days.filter((d) => rule.byMonth.includes(new Date(d).getUTCMonth() + 1))
  // Within one month: BYMONTHDAY and BYDAY (both: days matching both), or the first day's date.
  const monthCandidates = (y: number, m: number): Day[] => {
    const firstOfMonth = dayFrom(y, m, 1)
    const lastOfMonth = dayFrom(y, m, daysInMonth(y, m))
    if (rule.byMonthDay.length > 0 && rule.byDay.length > 0) {
      const weekdays = new Set(spanWeekdays(firstOfMonth, lastOfMonth, rule.byDay))
      return monthDays(y, m, rule.byMonthDay).filter((d) => weekdays.has(d))
    }
    if (rule.byMonthDay.length > 0) return monthDays(y, m, rule.byMonthDay)
    if (rule.byDay.length > 0) return spanWeekdays(firstOfMonth, lastOfMonth, rule.byDay)
    return monthDays(y, m, [d0])
  }

  switch (rule.freq) {
    case 'DAILY': {
      const day = addDays(first, i * rule.interval)
      const ok =
        (rule.byMonthDay.length === 0 ||
          monthCandidates(new Date(day).getUTCFullYear(), new Date(day).getUTCMonth() + 1).includes(day)) &&
        (rule.byDay.length === 0 || rule.byDay.some((b) => b.weekday === weekdayOf(day)))
      return { begins: day, days: ok ? inMonths([day]) : [] }
    }
    case 'WEEKLY': {
      const weekStart = addDays(first, -((weekdayOf(first) - rule.wkst + 7) % 7) + i * 7 * rule.interval)
      const weekdays = rule.byDay.length > 0 ? rule.byDay.map((b) => b.weekday) : [weekdayOf(first)]
      const days = weekdays.map((w) => addDays(weekStart, (w - rule.wkst + 7) % 7))
      return { begins: weekStart, days: setPositions(unique(inMonths(days)), rule.bySetPos) }
    }
    case 'MONTHLY': {
      const index = m0 - 1 + i * rule.interval
      const y = y0 + Math.floor(index / 12)
      const m = (index % 12) + 1
      return { begins: dayFrom(y, m, 1), days: setPositions(unique(inMonths(monthCandidates(y, m))), rule.bySetPos) }
    }
    case 'YEARLY': {
      const y = y0 + i * rule.interval
      let days: Day[]
      if (rule.byDay.length > 0 && rule.byMonth.length === 0 && rule.byMonthDay.length === 0) {
        // BYDAY alone in a yearly rule counts through the whole year (e.g. the 20th Monday).
        days = spanWeekdays(dayFrom(y, 1, 1), dayFrom(y, 12, 31), rule.byDay)
      } else {
        // BYMONTHDAY without BYMONTH runs through every month of the year (RFC 5545); with neither,
        // it's the first occurrence's month.
        const months =
          rule.byMonth.length > 0
            ? rule.byMonth
            : rule.byMonthDay.length > 0
              ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
              : [m0]
        days = months.flatMap((m) => monthCandidates(y, m))
      }
      return { begins: dayFrom(y, 1, 1), days: setPositions(unique(days), rule.bySetPos) }
    }
  }
}

/** The index of a period beginning a little before `day` (a rule without COUNT can start there:
 *  nothing before it is needed). */
function periodNear(rule: Rule, first: Day, day: Day): number {
  if (day <= first) return 0
  const a = new Date(first)
  const b = new Date(day)
  const elapsed =
    rule.freq === 'DAILY'
      ? (day - first) / DAY
      : rule.freq === 'WEEKLY'
        ? (day - first) / (7 * DAY)
        : rule.freq === 'MONTHLY'
          ? (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth()
          : b.getUTCFullYear() - a.getUTCFullYear()
  return Math.max(0, Math.floor(elapsed / rule.interval) - 1)
}

/**
 * A series' occurrence starts (wall times, or dates for all-day events) from `after` up to `until`,
 * in order, before exdates and overrides. As in Google Calendar, the event's own start is always the
 * first occurrence (and counts toward COUNT), even if the rule wouldn't produce it.
 */
function seriesStarts(series: CalendarEvent, after: string, until: string): string[] {
  const rule = parseRule(series.rrule!)
  const firstDay = dayOf(series.start.slice(0, 10))
  const time = series.allDay ? '' : series.start.slice(10)
  const keyOf = (day: Day) => dateOf(day) + time
  // UNTIL as a key in the series' own form, worked out once (an instant: its wall time in the zone).
  const u = rule.until
  const untilKey =
    u === null
      ? null
      : u.kind === 'date'
        ? series.allDay
          ? dateOf(u.day)
          : `${dateOf(u.day)}T23:59`
        : u.kind === 'wall'
          ? series.allDay
            ? u.wall.slice(0, 10)
            : u.wall
          : series.allDay
            ? utcFieldsToWallTime(u.ms).slice(0, 10)
            : instantToWallTime(u.ms, series.timeZone)
  const pastUntil = (key: string) =>
    untilKey !== null &&
    (key > untilKey ||
      // The same minute as an UNTIL instant: exactly, by the instant.
      (key === untilKey && u?.kind === 'instant' && !series.allDay && wallTimeToInstant(key, series.timeZone) > u.ms))

  const starts: string[] = []
  const emit = (key: string) => {
    if (key >= after) starts.push(key)
  }
  let count = 1
  if (pastUntil(series.start)) return starts
  if (series.start > until) return starts
  emit(series.start)
  if (rule.count !== null && count >= rule.count) return starts

  const from = rule.count === null ? periodNear(rule, firstDay, dayOf(after.slice(0, 10))) : 0
  const lastDay = dayOf(until.slice(0, 10))
  for (let i = from; i < from + MAX_PERIODS; i++) {
    const { begins, days } = period(rule, firstDay, i)
    if (begins > lastDay) return starts
    for (const day of days) {
      const key = keyOf(day)
      if (key <= series.start) continue
      if (pastUntil(key) || key > until) return starts
      emit(key)
      count++
      if (rule.count !== null && count >= rule.count) return starts
    }
  }
  return starts
}

/** Minutes between two wall times, as wall-clock arithmetic (a 9:00–10:00 meeting lasts an hour of
 *  clock time on every day, DST or not). */
const wallMinutes = (from: string, to: string) => (wallTimeToUtcFields(to) - wallTimeToUtcFields(from)) / MINUTE
const daysBetween = (from: string, to: string) => Math.round((dayOf(to) - dayOf(from)) / DAY)

/** One occurrence of an event, placed in time. */
function place(
  event: CalendarEvent,
  start: string,
  seriesId: string | null,
  key: string | null,
  viewZone: string
): Occurrence {
  if (event.allDay) {
    const length = daysBetween(event.start, event.end)
    const endDate = dateOf(addDays(dayOf(start), length))
    return {
      event,
      seriesId,
      occurrenceKey: key,
      allDay: true,
      startMs: dateStartInstant(start, viewZone),
      endMs: dateStartInstant(endDate, viewZone),
      startDate: start,
      endDate
    }
  }
  const end = utcFieldsToWallTime(wallTimeToUtcFields(start) + wallMinutes(event.start, event.end) * MINUTE)
  return {
    event,
    seriesId,
    occurrenceKey: key,
    allDay: false,
    startMs: wallTimeToInstant(start, event.timeZone),
    endMs: wallTimeToInstant(end, event.timeZone),
    startDate: null,
    endDate: null
  }
}

const overlaps = (o: Occurrence, range: OccurrenceRange) =>
  o.startMs < range.to && (o.endMs > range.from || (o.endMs === o.startMs && o.startMs >= range.from))

/** The wall times (or dates) in an event's own zone that could start an occurrence overlapping the
 *  range: a couple of days' margin either side covers every zone's offset, and the event's length
 *  reaches back from the range's start. The overlap check then keeps exactly the right ones. */
function startBounds(event: CalendarEvent, range: OccurrenceRange): { after: string; until: string } {
  const length = event.allDay ? daysBetween(event.start, event.end) * DAY : wallMinutes(event.start, event.end) * MINUTE
  const after = utcFieldsToWallTime(range.from - length - 2 * DAY)
  const until = utcFieldsToWallTime(range.to + 2 * DAY)
  return event.allDay ? { after: after.slice(0, 10), until: until.slice(0, 10) } : { after, until }
}

/** Whether a key is one of a series' occurrences (and not removed): an override for anything else
 *  (the series was moved, shortened or ended since) isn't shown. */
function isOccurrence(series: CalendarEvent, key: string): boolean {
  return !series.exdates.includes(key) && seriesStarts(series, key, key).includes(key)
}

/**
 * Every occurrence of the given events overlapping the range, in order of start. Pass all live
 * events (series, one-off events and overrides): overrides take their occurrences' places, and an
 * override whose series is gone isn't shown.
 */
export function expandEvents(events: CalendarEvent[], range: OccurrenceRange): Occurrence[] {
  const byId = new Map(events.map((e) => [e.id, e]))
  const overridesBySeries = new Map<string, CalendarEvent[]>()
  for (const e of events) {
    if (e.recurringEventId === null) continue
    const list = overridesBySeries.get(e.recurringEventId) ?? []
    list.push(e)
    overridesBySeries.set(e.recurringEventId, list)
  }

  const out: Occurrence[] = []
  for (const event of events) {
    if (event.recurringEventId !== null) {
      // An override is shown in its series' place, by its own times.
      const series = byId.get(event.recurringEventId)
      if (!series || series.rrule === null || event.originalStart === null) continue
      if (!isOccurrence(series, event.originalStart)) continue
      const o = place(event, event.start, series.id, event.originalStart, range.viewZone)
      if (overlaps(o, range)) out.push(o)
      continue
    }
    if (event.rrule === null) {
      const o = place(event, event.start, null, null, range.viewZone)
      if (overlaps(o, range)) out.push(o)
      continue
    }
    const replaced = new Set((overridesBySeries.get(event.id) ?? []).map((o) => o.originalStart))
    const removed = new Set(event.exdates)
    const { after, until } = startBounds(event, range)
    for (const start of seriesStarts(event, after, until)) {
      if (removed.has(start) || replaced.has(start)) continue
      const o = place(event, start, event.id, start, range.viewZone)
      if (overlaps(o, range)) out.push(o)
    }
  }
  return out.sort((a, b) => a.startMs - b.startMs || (a.event.id < b.event.id ? -1 : a.event.id > b.event.id ? 1 : 0))
}

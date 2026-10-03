import { describe, expect, it } from 'vitest'
import type { CalendarEvent } from '@ekagram/contract'
import { expandEvents, type OccurrenceRange } from './event-occurrences'
import { instantToWallTime, wallTimeToInstant, zoneOffsetMinutes } from './zoned-time'

// Expected values are worked out by hand from the zones' published rules (2026: London changes on
// 29 Mar and 25 Oct; New York on 8 Mar and 1 Nov), not taken from the code.

const iso = (ms: number) => new Date(ms).toISOString()
const utc = (s: string) => Date.parse(s)

let n = 0
function event(overrides: Partial<CalendarEvent>): CalendarEvent {
  return {
    id: `e${++n}`,
    title: 'Event',
    notes: '',
    allDay: false,
    start: '2026-10-05T09:00',
    end: '2026-10-05T10:00',
    timeZone: 'Europe/London',
    rrule: null,
    exdates: [],
    recurringEventId: null,
    originalStart: null,
    reminders: [],
    color: null,
    projectId: null,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...overrides
  }
}

const range = (from: string, to: string, viewZone = 'UTC'): OccurrenceRange => ({
  from: utc(from),
  to: utc(to),
  viewZone
})
/** Starts of the occurrences, as UTC instants. */
const starts = (events: CalendarEvent[], r: OccurrenceRange) => expandEvents(events, r).map((o) => iso(o.startMs))
/** Starts as dates, for date-shaped rules. */
const days = (events: CalendarEvent[], r: OccurrenceRange) =>
  expandEvents(events, r).map((o) => o.occurrenceKey?.slice(0, 10) ?? o.event.start.slice(0, 10))

describe('wall time in a zone', () => {
  it('places wall times at their instants, summer and winter', () => {
    expect(iso(wallTimeToInstant('2026-01-15T09:00', 'Europe/London'))).toBe('2026-01-15T09:00:00.000Z')
    expect(iso(wallTimeToInstant('2026-07-15T09:00', 'Europe/London'))).toBe('2026-07-15T08:00:00.000Z')
    expect(iso(wallTimeToInstant('2026-10-05T09:00', 'Asia/Kolkata'))).toBe('2026-10-05T03:30:00.000Z')
    expect(instantToWallTime(utc('2026-07-15T08:00:00Z'), 'Europe/London')).toBe('2026-07-15T09:00')
    expect(zoneOffsetMinutes(utc('2026-07-15T08:00:00Z'), 'America/New_York')).toBe(-240)
  })

  it('moves a time the clocks skip forward by the gap, and takes the first of a time that happens twice', () => {
    // 02:30 doesn't exist on 8 Mar 2026 in New York (02:00 → 03:00): read with EST, it is 03:30 EDT.
    expect(iso(wallTimeToInstant('2026-03-08T02:30', 'America/New_York'))).toBe('2026-03-08T07:30:00.000Z')
    // 01:30 happens twice on 1 Nov 2026 (EDT, then EST): the first is EDT.
    expect(iso(wallTimeToInstant('2026-11-01T01:30', 'America/New_York'))).toBe('2026-11-01T05:30:00.000Z')
  })
})

describe('expanding events', () => {
  it('keeps a weekly 9:00 at 9:00 through the clocks going back', () => {
    const standup = event({ start: '2026-10-19T09:00', end: '2026-10-19T09:15', rrule: 'FREQ=WEEKLY;COUNT=3' })
    const occurrences = expandEvents([standup], range('2026-10-01T00:00:00Z', '2026-12-01T00:00:00Z'))
    expect(occurrences.map((o) => iso(o.startMs))).toEqual([
      '2026-10-19T08:00:00.000Z', // BST
      '2026-10-26T09:00:00.000Z', // GMT
      '2026-11-02T09:00:00.000Z'
    ])
    expect(occurrences.map((o) => (o.endMs - o.startMs) / 60_000)).toEqual([15, 15, 15])
    expect(occurrences.map((o) => o.occurrenceKey)).toEqual([
      '2026-10-19T09:00',
      '2026-10-26T09:00',
      '2026-11-02T09:00'
    ])
  })

  it('places an occurrence in a skipped hour after the jump', () => {
    const late = event({
      start: '2026-03-01T02:30',
      end: '2026-03-01T03:00',
      timeZone: 'America/New_York',
      rrule: 'FREQ=WEEKLY;COUNT=2'
    })
    expect(starts([late], range('2026-02-01T00:00:00Z', '2026-04-01T00:00:00Z'))).toEqual([
      '2026-03-01T07:30:00.000Z',
      '2026-03-08T07:30:00.000Z'
    ])
  })

  it('repeats daily with COUNT, counting from the first occurrence even before the range', () => {
    const daily = event({ start: '2026-10-01T09:00', end: '2026-10-01T09:30', rrule: 'FREQ=DAILY;COUNT=5' })
    expect(starts([daily], range('2026-10-04T00:00:00Z', '2026-10-31T00:00:00Z'))).toEqual([
      '2026-10-04T08:00:00.000Z',
      '2026-10-05T08:00:00.000Z'
    ])
  })

  it('repeats on chosen weekdays, and every other week', () => {
    const mwf = event({ start: '2026-10-05T09:00', end: '2026-10-05T10:00', rrule: 'FREQ=WEEKLY;BYDAY=MO,WE,FR' })
    expect(days([mwf], range('2026-10-05T00:00:00Z', '2026-10-12T00:00:00Z'))).toEqual([
      '2026-10-05',
      '2026-10-07',
      '2026-10-09'
    ])
    const fortnightly = event({
      start: '2026-10-06T09:00',
      end: '2026-10-06T10:00',
      rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU'
    })
    expect(days([fortnightly], range('2026-10-01T00:00:00Z', '2026-11-10T00:00:00Z'))).toEqual([
      '2026-10-06',
      '2026-10-20',
      '2026-11-03'
    ])
  })

  it('skips months without the day, rather than moving it', () => {
    const on31 = event({ start: '2026-01-31T09:00', end: '2026-01-31T10:00', rrule: 'FREQ=MONTHLY;BYMONTHDAY=31' })
    expect(days([on31], range('2026-01-01T00:00:00Z', '2026-08-01T00:00:00Z'))).toEqual([
      '2026-01-31',
      '2026-03-31',
      '2026-05-31',
      '2026-07-31'
    ])
  })

  it('finds the last Friday, and the last weekday, of each month', () => {
    const lastFriday = event({ start: '2026-01-30T09:00', end: '2026-01-30T10:00', rrule: 'FREQ=MONTHLY;BYDAY=-1FR' })
    expect(days([lastFriday], range('2026-01-01T00:00:00Z', '2026-04-01T00:00:00Z'))).toEqual([
      '2026-01-30',
      '2026-02-27',
      '2026-03-27'
    ])
    const lastWeekday = event({
      start: '2026-01-30T09:00',
      end: '2026-01-30T10:00',
      rrule: 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1'
    })
    expect(days([lastWeekday], range('2026-01-01T00:00:00Z', '2026-04-01T00:00:00Z'))).toEqual([
      '2026-01-30',
      '2026-02-27',
      '2026-03-31'
    ])
  })

  it('repeats yearly: on its date, on 29 February only in leap years, and on the 20th Monday', () => {
    const birthday = event({ start: '2026-03-15T09:00', end: '2026-03-15T10:00', rrule: 'FREQ=YEARLY' })
    expect(days([birthday], range('2026-01-01T00:00:00Z', '2028-01-01T00:00:00Z'))).toEqual([
      '2026-03-15',
      '2027-03-15'
    ])
    const leap = event({
      start: '2024-02-29T09:00',
      end: '2024-02-29T10:00',
      rrule: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29'
    })
    expect(days([leap], range('2024-01-01T00:00:00Z', '2030-01-01T00:00:00Z'))).toEqual(['2024-02-29', '2028-02-29'])
    const twentiethMonday = event({
      start: '2026-05-18T09:00',
      end: '2026-05-18T10:00',
      rrule: 'FREQ=YEARLY;BYDAY=20MO;COUNT=1'
    })
    expect(days([twentiethMonday], range('2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z'))).toEqual(['2026-05-18'])
  })

  it('stops at UNTIL, a date (inclusive) or an instant (inclusive)', () => {
    const byDate = event({ start: '2026-10-05T09:00', end: '2026-10-05T10:00', rrule: 'FREQ=DAILY;UNTIL=20261007' })
    expect(days([byDate], range('2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z'))).toEqual([
      '2026-10-05',
      '2026-10-06',
      '2026-10-07'
    ])
    const byInstant = event({
      start: '2026-10-05T09:00',
      end: '2026-10-05T10:00',
      rrule: 'FREQ=DAILY;UNTIL=20261006T080000Z'
    })
    expect(starts([byInstant], range('2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z'))).toEqual([
      '2026-10-05T08:00:00.000Z',
      '2026-10-06T08:00:00.000Z'
    ])
  })

  it('drops removed occurrences and shows overrides in their place', () => {
    const series = event({
      start: '2026-10-05T09:00',
      end: '2026-10-05T09:30',
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
      exdates: ['2026-10-12T09:00']
    })
    const moved = event({
      start: '2026-10-20T10:00',
      end: '2026-10-20T10:30',
      recurringEventId: series.id,
      originalStart: '2026-10-19T09:00',
      title: 'Moved'
    })
    const orphan = event({
      start: '2026-10-21T10:00',
      end: '2026-10-21T10:30',
      recurringEventId: 'gone',
      originalStart: '2026-10-21T09:00'
    })
    const occurrences = expandEvents([series, moved, orphan], range('2026-10-01T00:00:00Z', '2026-10-31T00:00:00Z'))
    expect(
      occurrences.map((o) => [o.event.title, instantToWallTime(o.startMs, 'Europe/London'), o.occurrenceKey])
    ).toEqual([
      ['Event', '2026-10-05T09:00', '2026-10-05T09:00'],
      ['Moved', '2026-10-20T10:00', '2026-10-19T09:00'],
      ['Event', '2026-10-26T09:00', '2026-10-26T09:00']
    ])
    expect(occurrences.every((o) => o.seriesId === series.id)).toBe(true)
  })

  it('shows all-day events as whole days in the viewer’s zone', () => {
    const holiday = event({
      allDay: true,
      start: '2026-12-24',
      end: '2026-12-26',
      timeZone: 'UTC',
      rrule: 'FREQ=YEARLY'
    })
    const [first] = expandEvents([holiday], range('2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z', 'America/New_York'))
    expect(first).toMatchObject({
      allDay: true,
      startDate: '2026-12-24',
      endDate: '2026-12-26',
      occurrenceKey: '2026-12-24'
    })
    expect(iso(first.startMs)).toBe('2026-12-24T05:00:00.000Z')
    expect(iso(first.endMs)).toBe('2026-12-26T05:00:00.000Z')
  })

  it('returns what overlaps the range, one-off events included', () => {
    const long = event({ start: '2026-10-05T22:00', end: '2026-10-06T02:00' }) // 21:00Z to 01:00Z
    const before = event({ start: '2026-10-04T09:00', end: '2026-10-04T10:00' })
    expect(
      expandEvents([long, before], range('2026-10-06T00:00:00Z', '2026-10-07T00:00:00Z')).map((o) => o.event.id)
    ).toEqual([long.id])
  })

  it('keeps a long daily series fast to expand', () => {
    const daily = event({ start: '2016-01-01T09:00', end: '2016-01-01T09:15', rrule: 'FREQ=DAILY' })
    const t0 = performance.now()
    const month = expandEvents([daily], range('2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z'))
    expect(month).toHaveLength(31)
    // Expansion starts near the range, not at 2016: a generous bound against that regressing.
    expect(performance.now() - t0).toBeLessThan(2000)
  })

  it('counts the event’s own start as the first occurrence, as Google Calendar does', () => {
    // Created on Tuesday 6 Oct, repeating on Mondays three times: Tue 6, Mon 12, Mon 19.
    const offRule = event({ start: '2026-10-06T09:00', end: '2026-10-06T10:00', rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3' })
    expect(days([offRule], range('2026-10-01T00:00:00Z', '2026-12-01T00:00:00Z'))).toEqual([
      '2026-10-06',
      '2026-10-12',
      '2026-10-19'
    ])
  })

  it('runs a yearly BYMONTHDAY through every month', () => {
    const mid = event({ start: '2026-03-15T09:00', end: '2026-03-15T10:00', rrule: 'FREQ=YEARLY;BYMONTHDAY=15' })
    expect(days([mid], range('2026-03-01T00:00:00Z', '2026-07-01T00:00:00Z'))).toEqual([
      '2026-03-15',
      '2026-04-15',
      '2026-05-15',
      '2026-06-15'
    ])
  })

  it('hides an override whose occurrence no longer exists (the series was moved or ended)', () => {
    const series = event({ start: '2026-10-05T10:00', end: '2026-10-05T10:30', rrule: 'FREQ=WEEKLY;BYDAY=MO' })
    // Made when the series was at 9:00; the series has since moved to 10:00.
    const stale = event({
      start: '2026-10-20T09:00',
      end: '2026-10-20T09:30',
      recurringEventId: series.id,
      originalStart: '2026-10-19T09:00'
    })
    const ended = event({ start: '2026-10-05T09:00', end: '2026-10-05T09:30', rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=2' })
    const pastEnd = event({
      start: '2026-10-27T09:00',
      end: '2026-10-27T09:30',
      recurringEventId: ended.id,
      originalStart: '2026-10-26T09:00'
    })
    const shown = expandEvents([series, stale, ended, pastEnd], range('2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z'))
    expect(shown.some((o) => o.event.id === stale.id || o.event.id === pastEnd.id)).toBe(false)
  })

  it('finds an occurrence that began before the range and runs into it, deep into a long series', () => {
    const night = event({ start: '2016-01-01T22:00', end: '2016-01-02T02:00', rrule: 'FREQ=DAILY' })
    const shown = expandEvents([night], range('2026-10-06T00:00:00Z', '2026-10-06T00:30:00Z'))
    // 5 Oct 22:00 BST (21:00Z) to 6 Oct 02:00 BST (01:00Z) overlaps the half hour after midnight UTC.
    expect(shown.map((o) => o.occurrenceKey)).toEqual(['2026-10-05T22:00'])
  })
})

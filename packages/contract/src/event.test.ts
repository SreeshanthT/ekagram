import { describe, expect, it } from 'vitest'
import { eventFromNew, eventSchema, type CalendarEvent } from './event'
import { eventProblems, isTimeZone, rruleProblem } from './event-rules'
import { syncMutationSchema } from './sync'

const at = '2026-10-03T09:00:00.000Z'
const timed = (overrides: Partial<CalendarEvent> = {}): CalendarEvent => ({
  ...eventFromNew(
    { title: 'Standup', allDay: false, start: '2026-10-05T09:00', end: '2026-10-05T09:15', timeZone: 'Europe/London' },
    'e1',
    at
  ),
  ...overrides
})
const ok = (e: CalendarEvent) => eventSchema.safeParse(e).success
const problems = (e: CalendarEvent) =>
  (eventSchema.safeParse(e).error?.issues ?? []).map((i) => `${i.path.join('.')}: ${i.message}`)

describe('events', () => {
  it('accepts a timed event in its own zone, and an all-day one by dates (end exclusive)', () => {
    expect(ok(timed())).toBe(true)
    expect(ok(timed({ allDay: true, start: '2026-10-05', end: '2026-10-06' }))).toBe(true)
    expect(ok(timed({ timeZone: 'America/Los_Angeles' }))).toBe(true)
    expect(ok(timed({ timeZone: 'UTC' }))).toBe(true)
  })

  it('keeps times in the form the event uses, and real', () => {
    expect(problems(timed({ start: '2026-10-05' }))).toContain(
      'start: must be a local date and time (YYYY-MM-DDTHH:mm)'
    )
    expect(ok(timed({ start: '2026-10-05T09:00:00Z' }))).toBe(false) // an instant isn't a wall time
    expect(ok(timed({ start: '2026-02-30T09:00' }))).toBe(false)
    expect(ok(timed({ start: '2026-10-05T24:00' }))).toBe(false)
    expect(ok(timed({ allDay: true, start: '2026-10-05T09:00', end: '2026-10-06' }))).toBe(false)
  })

  it('needs the end after the start (a timed event may be a moment long)', () => {
    expect(ok(timed({ end: '2026-10-05T08:59' }))).toBe(false)
    expect(ok(timed({ end: '2026-10-05T09:00' }))).toBe(true)
    expect(ok(timed({ allDay: true, start: '2026-10-05', end: '2026-10-05' }))).toBe(false)
  })

  it('knows real time zones only', () => {
    expect(isTimeZone('Asia/Kolkata')).toBe(true)
    expect(isTimeZone('Mars/Olympus')).toBe(false)
    expect(isTimeZone('')).toBe(false)
    // IANA names as written, not offsets or other spellings an engine may also accept.
    expect(isTimeZone('America/Argentina/Buenos_Aires')).toBe(true)
    expect(isTimeZone('Etc/GMT+5')).toBe(true)
    expect(isTimeZone('UTC')).toBe(true)
    expect(isTimeZone('europe/london')).toBe(false)
    expect(isTimeZone('+05:30')).toBe(false)
    expect(ok(timed({ timeZone: 'GMT+5:30' }))).toBe(false)
  })

  it('takes the RRULEs calendars use, and refuses the rest', () => {
    for (const rule of [
      'FREQ=DAILY',
      'FREQ=WEEKLY;BYDAY=MO,WE,FR',
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;UNTIL=20261231T235959Z',
      'FREQ=MONTHLY;BYDAY=-1FR',
      'FREQ=MONTHLY;BYMONTHDAY=15;COUNT=10',
      'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
      'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29'
    ]) {
      expect(rruleProblem(rule), rule).toBeNull()
    }
    expect(rruleProblem('BYDAY=MO')).toBe('FREQ is required')
    expect(rruleProblem('FREQ=YEARLY;BYDAY=20MO')).toBeNull() // the 20th Monday of the year
    expect(rruleProblem('FREQ=YEARLY;BYDAY=-53SU')).toBeNull()
    expect(rruleProblem('FREQ=MONTHLY;BYDAY=+MO')).toMatch(/bad BYDAY/) // a sign needs a number
    expect(rruleProblem('FREQ=YEARLY;BYDAY=54MO')).toMatch(/bad BYDAY/)
    expect(rruleProblem('FREQ=HOURLY')).toMatch(/bad FREQ/)
    expect(rruleProblem('FREQ=DAILY;COUNT=3;UNTIL=20261231')).toBe('COUNT and UNTIL together')
    expect(rruleProblem('FREQ=DAILY;BYHOUR=9')).toMatch(/unsupported/)
    expect(rruleProblem('RRULE:FREQ=DAILY')).not.toBeNull()
    expect(ok(timed({ rrule: 'FREQ=SOMETIMES' }))).toBe(false)
  })

  it('makes an override point at its series and the occurrence it replaces, and not repeat', () => {
    const override = timed({ id: 'e2', recurringEventId: 'e1', originalStart: '2026-10-12T09:00' })
    expect(ok(override)).toBe(true)
    expect(ok(timed({ recurringEventId: 'e1' }))).toBe(false)
    // One occurrence of an all-day series moved to 9:00 keeps the series' date as originalStart.
    expect(ok(timed({ id: 'e3', recurringEventId: 'e1', originalStart: '2026-10-12' }))).toBe(true)
    expect(ok(timed({ id: 'e3', recurringEventId: 'e1', originalStart: 'next week' }))).toBe(false)
    expect(ok({ ...override, rrule: 'FREQ=DAILY' })).toBe(false)
    expect(ok(timed({ rrule: 'FREQ=WEEKLY', exdates: ['2026-10-12T09:00'] }))).toBe(true)
    expect(ok(timed({ rrule: 'FREQ=WEEKLY', exdates: ['2026-10-12'] }))).toBe(false)
  })

  it('takes a few distinct reminders, up to four weeks ahead', () => {
    expect(ok(timed({ reminders: [0, 10, 1440] }))).toBe(true)
    expect(ok(timed({ reminders: [10, 10] }))).toBe(false)
    expect(ok(timed({ reminders: [40_321] }))).toBe(false)
    expect(ok(timed({ reminders: [1, 2, 3, 4, 5, 6] }))).toBe(false)
  })

  it('syncs with the same rules', () => {
    const upsert = (data: CalendarEvent) =>
      syncMutationSchema.safeParse({ mutationId: 'm', op: 'upsert', entity: 'event', data })
    expect(upsert(timed()).success).toBe(true)
    expect(upsert(timed({ end: '2026-10-05T08:00' })).success).toBe(false)
  })
})

describe('the rules without zod (for the web app)', () => {
  it('agree with the schema on every case', () => {
    const cases: Partial<CalendarEvent>[] = [
      {},
      { allDay: true, start: '2026-10-05', end: '2026-10-06' },
      { start: '2026-10-05' },
      { start: '2026-02-30T09:00' },
      { end: '2026-10-05T08:59' },
      { allDay: true, start: '2026-10-05', end: '2026-10-05' },
      { timeZone: 'Mars/Olympus' },
      { rrule: 'FREQ=WEEKLY;BYDAY=MO' },
      { rrule: 'FREQ=HOURLY' },
      { recurringEventId: 'e1' },
      { recurringEventId: 'e1', originalStart: '2026-10-12T09:00' },
      { recurringEventId: 'e1', originalStart: '2026-10-12T09:00', rrule: 'FREQ=DAILY' },
      { exdates: ['2026-10-12'] },
      { reminders: [10, 10] },
      { reminders: [40_321] },
      { reminders: [1.5] },
      { color: 'red' },
      { title: '   ' },
      { title: 'x'.repeat(501) },
      { notes: 'x'.repeat(5001) }
    ]
    for (const overrides of cases) {
      const event = timed(overrides)
      expect(eventProblems(event).length === 0, JSON.stringify(overrides)).toBe(ok(event))
    }
  })
})

describe('focus sessions time-blocked for an event (#145)', () => {
  it('sync checks the event id as REST does, and accepts sessions without one', () => {
    const upsert = (eventId: unknown) =>
      syncMutationSchema.safeParse({
        mutationId: 'm',
        op: 'upsert',
        entity: 'focusSession',
        data: { id: 's1', taskId: null, eventId, startedAt: at, durationSeconds: 1500, updatedAt: at }
      }).success
    expect(upsert('standup')).toBe(true)
    expect(upsert(null)).toBe(true)
    expect(upsert(undefined)).toBe(true)
    expect(upsert('')).toBe(false)
    expect(upsert('x'.repeat(1000))).toBe(false)
  })
})

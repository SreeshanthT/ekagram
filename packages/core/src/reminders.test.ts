import { describe, expect, it } from 'vitest'
import type { CalendarEvent } from '@ekagram/contract'
import { createReminderClock, dueReminders, reminderLead } from './reminders'

const utc = (s: string) => Date.parse(s)
const event = (overrides: Partial<CalendarEvent>): CalendarEvent => ({
  id: 'e',
  title: 'Standup',
  notes: '',
  allDay: false,
  start: '2026-10-05T09:00',
  end: '2026-10-05T09:15',
  timeZone: 'Europe/London',
  rrule: null,
  exdates: [],
  recurringEventId: null,
  originalStart: null,
  reminders: [10],
  color: null,
  projectId: null,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  ...overrides
})
const iso = (ms: number) => new Date(ms).toISOString()

describe('reminders', () => {
  it('are due their minutes before the start, at the start’s instant in the event’s zone', () => {
    // 09:00 BST is 08:00 UTC; 10 minutes before is 07:50.
    const due = dueReminders([event({ reminders: [0, 10] })], utc('2026-10-05T00:00:00Z'), utc('2026-10-06T00:00:00Z'))
    expect(due.map((r) => [iso(r.at), r.minutes])).toEqual([
      ['2026-10-05T07:50:00.000Z', 10],
      ['2026-10-05T08:00:00.000Z', 0]
    ])
  })

  it('come for each occurrence of a series, and an override’s own time and reminders', () => {
    const series = event({ id: 's', rrule: 'FREQ=DAILY;COUNT=3' })
    const moved = event({
      id: 'o',
      start: '2026-10-06T11:00',
      end: '2026-10-06T11:15',
      recurringEventId: 's',
      originalStart: '2026-10-06T09:00',
      reminders: [5]
    })
    const due = dueReminders([series, moved], utc('2026-10-05T00:00:00Z'), utc('2026-10-08T00:00:00Z'))
    expect(due.map((r) => iso(r.at))).toEqual([
      '2026-10-05T07:50:00.000Z',
      '2026-10-06T09:55:00.000Z', // the override: 11:00 BST less 5 minutes
      '2026-10-07T07:50:00.000Z'
    ])
  })

  it('remind of all-day events from midnight in their own zone, up to four weeks ahead', () => {
    const holiday = event({
      allDay: true,
      start: '2026-12-25',
      end: '2026-12-26',
      timeZone: 'America/New_York',
      reminders: [1440, 40_320]
    })
    const due = dueReminders([holiday], utc('2026-11-01T00:00:00Z'), utc('2026-12-31T00:00:00Z'))
    expect(due.map((r) => iso(r.at))).toEqual(['2026-11-27T05:00:00.000Z', '2026-12-24T05:00:00.000Z'])
  })

  it('give a new key when the event moves, so the new time is reminded of too', () => {
    const at9 = dueReminders([event({})], utc('2026-10-05T00:00:00Z'), utc('2026-10-06T00:00:00Z'))[0]
    const at10 = dueReminders(
      [event({ start: '2026-10-05T10:00', end: '2026-10-05T10:15' })],
      utc('2026-10-05T00:00:00Z'),
      utc('2026-10-06T00:00:00Z')
    )[0]
    expect(at9.key).not.toBe(at10.key)
  })

  it('fire once each as time passes, catching up a little after a gap but not an hour', () => {
    const events = [
      event({ id: 'old', start: '2026-10-05T08:40', end: '2026-10-05T08:45', reminders: [0] }), // 07:40 UTC
      event({ id: 'recent', reminders: [10] }), // 07:50 UTC
      event({ id: 'later', start: '2026-10-05T09:00', end: '2026-10-05T09:15', reminders: [0] }) // 08:00 UTC
    ]
    // The app starts at 07:55, last having checked an hour ago: 07:50 is within the catch-up window,
    // 07:40 (15 minutes ago) isn't.
    const clock = createReminderClock(utc('2026-10-05T06:55:00Z'), utc('2026-10-05T07:55:00Z'))
    expect(clock.check(events, utc('2026-10-05T07:55:00Z')).map((r) => r.occurrence.event.id)).toEqual(['recent'])
    expect(clock.check(events, utc('2026-10-05T07:55:20Z'))).toEqual([]) // not twice
    expect(clock.check(events, utc('2026-10-05T07:50:30Z'))).toEqual([]) // a clock going back fires nothing
    expect(clock.check(events, utc('2026-10-05T08:00:15Z')).map((r) => r.occurrence.event.id)).toEqual(['later'])
    expect(clock.checkedTo).toBe(utc('2026-10-05T08:00:15Z'))
  })

  it('say how far ahead in words', () => {
    expect([0, 1, 10, 60, 90, 100, 120, 1440, 2880, 2160].map(reminderLead)).toEqual([
      'Starting now',
      'In 1 minute',
      'In 10 minutes',
      'In 1 hour',
      'In 90 minutes', // not "1.5 hours"
      'In 100 minutes',
      'In 2 hours',
      'In 1 day',
      'In 2 days',
      'In 36 hours'
    ])
  })

  it('skip an event that can’t be expanded, and keep the others', () => {
    const errors: unknown[] = []
    const broken = event({ id: 'broken', timeZone: 'Not/AZone' })
    const due = dueReminders(
      [broken, event({ id: 'fine' })],
      utc('2026-10-05T00:00:00Z'),
      utc('2026-10-06T00:00:00Z'),
      (e) => errors.push(e)
    )
    expect(due.map((r) => r.occurrence.event.id)).toEqual(['fine'])
    expect(errors).toHaveLength(1)
  })

  it('treat a saved point in the future as now', () => {
    const clock = createReminderClock(utc('2027-01-01T00:00:00Z'), utc('2026-10-05T07:45:00Z'))
    expect(clock.check([event({})], utc('2026-10-05T07:50:20Z')).map((r) => r.occurrence.event.id)).toEqual(['e'])
  })
})

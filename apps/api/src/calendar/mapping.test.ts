import type { CalendarEvent, Task } from '@ekagram/contract'
import { describe, expect, it } from 'vitest'
import type { GoogleEvent } from './googleCalendar'
import {
  eventFromGoogle,
  eventToGoogle,
  googleIdFor,
  instanceId,
  localIdFor,
  taskFromGoogle,
  taskToGoogle,
  type FromGoogleContext
} from './mapping'

const event = (overrides: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'e1',
  title: 'Standup',
  notes: 'Room 4',
  allDay: false,
  start: '2026-10-05T09:00',
  end: '2026-10-05T09:15',
  timeZone: 'Europe/London',
  rrule: null,
  exdates: [],
  recurringEventId: null,
  originalStart: null,
  reminders: [10],
  color: '#ff8800',
  projectId: null,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  ...overrides
})

const ctx = (overrides: Partial<FromGoogleContext> = {}): FromGoogleContext => ({
  calendarZone: 'Europe/London',
  defaultReminders: [30],
  existing: null,
  series: null,
  now: '2026-10-04T00:00:00.000Z',
  ...overrides
})

describe('ids', () => {
  it('gives Ekagram’s records steady Google ids in Google’s alphabet, and Google’s events steady Ekagram ids', () => {
    expect(googleIdFor('event', 'e1')).toBe(googleIdFor('event', 'e1'))
    expect(googleIdFor('event', 'e1')).not.toBe(googleIdFor('task', 'e1'))
    expect(googleIdFor('event', 'e1')).toMatch(/^[0-9a-v]{5,1024}$/)
    expect(localIdFor('abc123')).toBe(localIdFor('abc123'))
    expect(localIdFor('abc123')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  })

  it('names an occurrence by the series and its original start, in UTC for timed events', () => {
    expect(instanceId('g1', { allDay: false, timeZone: 'Europe/London' }, '2026-10-05T09:00')).toBe(
      'g1_20261005T080000Z'
    )
    expect(instanceId('g1', { allDay: true, timeZone: 'Europe/London' }, '2026-10-05')).toBe('g1_20261005')
  })
})

describe('Ekagram → Google', () => {
  it('sends wall times with their zone, the repeat with its removed occurrences, and reminders', () => {
    const body = eventToGoogle(event({ rrule: 'FREQ=WEEKLY;BYDAY=MO', exdates: ['2026-10-12T09:00'] }))
    expect(body).toMatchObject({
      summary: 'Standup',
      description: 'Room 4',
      start: { dateTime: '2026-10-05T09:00:00', timeZone: 'Europe/London' },
      end: { dateTime: '2026-10-05T09:15:00', timeZone: 'Europe/London' },
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO', 'EXDATE;TZID=Europe/London:20261012T090000'],
      reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }] }
    })
    expect(
      eventToGoogle(
        event({ allDay: true, start: '2026-10-05', end: '2026-10-06', rrule: 'FREQ=YEARLY', exdates: ['2027-10-05'] })
      )
    ).toMatchObject({
      start: { date: '2026-10-05' },
      end: { date: '2026-10-06' },
      recurrence: ['RRULE:FREQ=YEARLY', 'EXDATE;VALUE=DATE:20271005']
    })
  })

  it('sends a changed occurrence as an exception to its series', () => {
    const series = event({ rrule: 'FREQ=DAILY' })
    const body = eventToGoogle(
      event({
        id: 'o1',
        start: '2026-10-06T10:00',
        end: '2026-10-06T10:15',
        recurringEventId: 'e1',
        originalStart: '2026-10-06T09:00'
      }),
      { googleId: 'g1', event: series }
    )
    expect(body).toMatchObject({
      recurringEventId: 'g1',
      originalStartTime: { dateTime: '2026-10-06T09:00:00', timeZone: 'Europe/London' }
    })
    expect(body.recurrence).toBeUndefined()
  })
})

describe('Google → Ekagram', () => {
  it('reads a timed event as a wall time in its zone, keeping what Google doesn’t hold', () => {
    const item: GoogleEvent = {
      id: 'g1',
      summary: ' Review ',
      start: { dateTime: '2026-10-05T17:00:00+01:00', timeZone: 'Europe/London' },
      end: { dateTime: '2026-10-05T17:30:00+01:00', timeZone: 'Europe/London' },
      reminders: { useDefault: true },
      updated: '2026-10-03T10:00:00.000Z'
    }
    const result = eventFromGoogle(
      'l1',
      item,
      ctx({ existing: event({ id: 'l1', color: '#00aa00', projectId: 'p1' }) })
    )
    expect(result).toEqual({
      ok: true,
      event: expect.objectContaining({
        id: 'l1',
        title: 'Review',
        notes: '',
        start: '2026-10-05T17:00',
        end: '2026-10-05T17:30',
        timeZone: 'Europe/London',
        reminders: [30],
        color: '#00aa00',
        projectId: 'p1',
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-03T10:00:00.000Z'
      })
    })
  })

  it('falls back to the calendar’s zone, and names an untitled event', () => {
    const result = eventFromGoogle(
      'l1',
      { id: 'g1', start: { dateTime: '2026-10-05T08:00:00Z' }, end: { dateTime: '2026-10-05T09:00:00Z' } },
      ctx({ calendarZone: 'Asia/Kolkata' })
    )
    expect(result).toMatchObject({
      ok: true,
      event: { title: '(No title)', timeZone: 'Asia/Kolkata', start: '2026-10-05T13:30', end: '2026-10-05T14:30' }
    })
  })

  it('reads a repeat and its removed occurrences, in any of Google’s EXDATE forms', () => {
    const result = eventFromGoogle(
      'l1',
      {
        id: 'g1',
        summary: 'Gym',
        start: { dateTime: '2026-10-05T07:00:00+01:00', timeZone: 'Europe/London' },
        end: { dateTime: '2026-10-05T08:00:00+01:00', timeZone: 'Europe/London' },
        recurrence: [
          'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261231T235959Z',
          'EXDATE;TZID=Europe/London:20261007T070000,20261012T070000',
          'EXDATE:20261014T060000Z'
        ]
      },
      ctx()
    )
    expect(result).toMatchObject({
      ok: true,
      event: {
        rrule: 'FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261231T235959Z',
        exdates: ['2026-10-07T07:00', '2026-10-12T07:00', '2026-10-14T07:00']
      }
    })
  })

  it('leaves out repeats Ekagram can’t express, saying why', () => {
    const base = { id: 'g1', start: { date: '2026-10-05' }, end: { date: '2026-10-06' } }
    expect(eventFromGoogle('l1', { ...base, recurrence: ['RRULE:FREQ=HOURLY'] }, ctx())).toEqual({
      ok: false,
      reason: 'unsupported repeat'
    })
    expect(
      eventFromGoogle('l1', { ...base, recurrence: ['RRULE:FREQ=DAILY', 'RDATE;VALUE=DATE:20261009'] }, ctx())
    ).toEqual({
      ok: false,
      reason: 'unsupported repeat'
    })
  })

  it('reads an exception as an override of its series, by the original start in the series’ form', () => {
    const series = event({ id: 's1', rrule: 'FREQ=DAILY' })
    const result = eventFromGoogle(
      'o1',
      {
        id: 'g1_20261006T080000Z',
        recurringEventId: 'g1',
        originalStartTime: { dateTime: '2026-10-06T09:00:00+01:00', timeZone: 'Europe/London' },
        summary: 'Standup (moved)',
        start: { dateTime: '2026-10-06T10:00:00+01:00' },
        end: { dateTime: '2026-10-06T10:15:00+01:00' }
      },
      ctx({ series })
    )
    expect(result).toMatchObject({
      ok: true,
      event: { recurringEventId: 's1', originalStart: '2026-10-06T09:00', start: '2026-10-06T10:00', rrule: null }
    })
    expect(eventFromGoogle('o1', { id: 'x', recurringEventId: 'g9', start: { date: '2026-10-05' } }, ctx())).toEqual({
      ok: false,
      reason: 'series not synced'
    })
  })

  it('round-trips an event through Google', () => {
    const original = event({ rrule: 'FREQ=WEEKLY;BYDAY=MO', exdates: ['2026-10-12T09:00'], reminders: [0, 10] })
    const body = eventToGoogle(original) as unknown as GoogleEvent
    const back = eventFromGoogle('e1', { ...body, id: 'g1', updated: original.updatedAt }, ctx({ existing: original }))
    expect(back).toEqual({ ok: true, event: original })
  })
})

describe('tasks', () => {
  const task = { id: 't1', title: 'File taxes', notes: 'Form 16', dueDate: '2026-10-09' } as Task

  it('go to Google as free all-day events', () => {
    expect(taskToGoogle(task)).toMatchObject({
      summary: 'File taxes',
      start: { date: '2026-10-09' },
      end: { date: '2026-10-10' },
      transparency: 'transparent'
    })
  })

  it('take a new title or day from Google', () => {
    expect(
      taskFromGoogle({ id: 'g', summary: 'File taxes!', start: { date: '2026-10-12' } }, task, 'UTC')
    ).toMatchObject({
      title: 'File taxes!',
      dueDate: '2026-10-12'
    })
    expect(
      taskFromGoogle({ id: 'g', summary: '  ', start: { dateTime: '2026-10-11T23:30:00Z' } }, task, 'Asia/Kolkata')
    ).toMatchObject({
      title: 'File taxes',
      dueDate: '2026-10-12'
    })
  })
})

describe('Google → Ekagram, the unusual cases', () => {
  it('reads times without an offset in their own zone, and any zone it can’t use as the calendar’s', () => {
    const result = eventFromGoogle(
      'l1',
      {
        id: 'g',
        start: { dateTime: '2026-10-05T09:00:00', timeZone: 'America/New_York' },
        end: { dateTime: '2026-10-05T10:00:00', timeZone: 'America/New_York' }
      },
      ctx()
    )
    expect(result).toMatchObject({ ok: true, event: { timeZone: 'America/New_York', start: '2026-10-05T09:00' } })
    const nowhere = eventFromGoogle(
      'l1',
      {
        id: 'g',
        start: { dateTime: '2026-10-05T09:00:00Z', timeZone: 'Mars/Base' },
        end: { dateTime: '2026-10-05T10:00:00Z' }
      },
      ctx({ calendarZone: 'Not/AZone' })
    )
    expect(nowhere).toMatchObject({ ok: true, event: { timeZone: 'UTC', start: '2026-10-05T09:00' } })
    // A floating end in another zone is converted into the event's.
    const mixed = eventFromGoogle(
      'l1',
      {
        id: 'g',
        start: { dateTime: '2026-10-05T09:00:00+01:00', timeZone: 'Europe/London' },
        end: { dateTime: '2026-10-05T10:00:00', timeZone: 'Europe/Paris' }
      },
      ctx()
    )
    expect(mixed).toMatchObject({ ok: true, event: { end: '2026-10-05T09:00' } })
  })

  it('fills in a missing end, keeps an end that’s before the start at the start, and needs a start', () => {
    expect(eventFromGoogle('l1', { id: 'g', start: { date: '2026-10-05' } }, ctx())).toMatchObject({
      ok: true,
      event: { allDay: true, end: '2026-10-06' }
    })
    expect(
      eventFromGoogle(
        'l1',
        { id: 'g', start: { dateTime: '2026-10-05T10:00:00Z' }, end: { dateTime: '2026-10-05T09:00:00Z' } },
        ctx()
      )
    ).toMatchObject({ ok: true, event: { end: '2026-10-05T11:00' } })
    expect(eventFromGoogle('l1', { id: 'g', end: { date: '2026-10-05' } }, ctx())).toEqual({
      ok: false,
      reason: 'no start'
    })
  })

  it('reads every EXDATE form, and leaves out one it can’t read', () => {
    const timed = {
      id: 'g',
      start: { dateTime: '2026-10-05T09:00:00+01:00' },
      end: { dateTime: '2026-10-05T10:00:00+01:00' }
    }
    expect(
      eventFromGoogle(
        'l1',
        { ...timed, recurrence: ['RRULE:FREQ=DAILY', 'EXDATE;VALUE=DATE:20261006', 'EXDATE:20261007T090000'] },
        ctx()
      )
    ).toMatchObject({ ok: true, event: { exdates: ['2026-10-06T00:00', '2026-10-07T09:00'] } })
    expect(eventFromGoogle('l1', { ...timed, recurrence: ['RRULE:FREQ=DAILY', 'EXDATE:tomorrow'] }, ctx())).toEqual({
      ok: false,
      reason: 'unreadable EXDATE'
    })
    const allDay = { id: 'g', start: { date: '2026-10-05' }, end: { date: '2026-10-06' } }
    expect(
      eventFromGoogle('l1', { ...allDay, recurrence: ['RRULE:FREQ=DAILY', 'EXDATE:20261006T000000Z'] }, ctx())
    ).toMatchObject({ ok: true, event: { exdates: ['2026-10-06'] } })
  })

  it('needs an occurrence’s original start, and a valid event', () => {
    const series = event({ id: 's1', rrule: 'FREQ=DAILY' })
    expect(
      eventFromGoogle(
        'o1',
        { id: 'x', recurringEventId: 'g1', start: { dateTime: '2026-10-06T10:00:00Z' } },
        ctx({ series })
      )
    ).toEqual({ ok: false, reason: 'no original start' })
    // An all-day series with a timed exception: the original start is its date.
    const allDaySeries = event({ id: 's2', allDay: true, start: '2026-10-05', end: '2026-10-06', rrule: 'FREQ=DAILY' })
    expect(
      eventFromGoogle(
        'o2',
        {
          id: 'x',
          recurringEventId: 'g2',
          originalStartTime: { dateTime: '2026-10-06T00:00:00Z' },
          start: { date: '2026-10-06' }
        },
        ctx({ series: allDaySeries })
      )
    ).toMatchObject({ ok: true, event: { originalStart: '2026-10-06' } })
    // Fails the event rules: a colour from Ekagram that isn't one.
    expect(
      eventFromGoogle('l1', { id: 'g', start: { date: '2026-10-05' } }, ctx({ existing: event({ color: 'red' }) }))
    ).toMatchObject({ ok: false })
  })
})

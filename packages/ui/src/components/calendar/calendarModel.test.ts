import { describe, expect, it } from 'vitest'
import type { CalendarEvent } from '@ekagram/contract'
import { expandEvents } from '@ekagram/core'
import {
  isEditableRule,
  layoutDay,
  layoutFocus,
  movedTimes,
  planChange,
  planDelete,
  repeatFromRule,
  ruleFromRepeat,
  viewDays,
  weekdayPlace
} from './calendarModel'

const event = (overrides: Partial<CalendarEvent>): CalendarEvent => ({
  id: 'e',
  title: 'Event',
  notes: '',
  allDay: false,
  start: '2026-10-05T09:00',
  end: '2026-10-05T10:00',
  timeZone: 'UTC',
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
})

const expand = (events: CalendarEvent[], from = '2026-10-01', to = '2026-11-01') =>
  expandEvents(events, { from: Date.parse(`${from}T00:00:00Z`), to: Date.parse(`${to}T00:00:00Z`), viewZone: 'UTC' })

describe('calendar views', () => {
  it('shows whole Monday-first weeks around a month, one week, one day, or 30 days', () => {
    const october = viewDays('month', '2026-10-15')
    expect(october[0]).toBe('2026-09-28') // the Monday before 1 Oct (a Thursday)
    expect(october.at(-1)).toBe('2026-11-01') // the Sunday after 31 Oct (a Saturday)
    expect(october).toHaveLength(35)
    expect(viewDays('week', '2026-10-08')).toEqual([
      '2026-10-05',
      '2026-10-06',
      '2026-10-07',
      '2026-10-08',
      '2026-10-09',
      '2026-10-10',
      '2026-10-11'
    ])
    expect(viewDays('day', '2026-10-08')).toEqual(['2026-10-08'])
    expect(viewDays('agenda', '2026-10-08')).toHaveLength(30)
  })

  it('lays out a day: overlapping events side by side, others full width', () => {
    const occurrences = expand([
      event({ id: 'a', start: '2026-10-05T09:00', end: '2026-10-05T10:00' }),
      event({ id: 'b', start: '2026-10-05T09:30', end: '2026-10-05T11:00' }),
      event({ id: 'c', start: '2026-10-05T10:30', end: '2026-10-05T11:30' }),
      event({ id: 'd', start: '2026-10-05T13:00', end: '2026-10-05T13:05' })
    ])
    const placed = Object.fromEntries(
      layoutDay(occurrences, '2026-10-05', 'UTC').map((p) => [
        p.occurrence.event.id,
        [p.top, p.height, p.column, p.columns]
      ])
    )
    expect(placed).toEqual({
      a: [540, 60, 0, 2],
      b: [570, 90, 1, 2],
      c: [630, 60, 0, 2], // a has ended, so c takes its column
      d: [780, 20, 0, 1] // a 5-minute event is drawn 20 minutes tall
    })
  })
})

describe('the repeat editor', () => {
  it('turns choices into RRULEs and back', () => {
    const start = '2026-10-13T09:00' // the 2nd Tuesday of October
    const weekly = { ...repeatFromRule(null, start), frequency: 'WEEKLY' as const, weekdays: [3, 1] }
    expect(ruleFromRepeat(weekly, start)).toBe('FREQ=WEEKLY;BYDAY=TU,TH')
    expect(ruleFromRepeat({ ...weekly, frequency: 'MONTHLY', monthly: 'weekdayOfMonth' }, start)).toBe(
      'FREQ=MONTHLY;BYDAY=2TU'
    )
    expect(
      ruleFromRepeat({ ...weekly, frequency: 'MONTHLY', monthly: 'dayOfMonth', ends: 'after', count: 6 }, start)
    ).toBe('FREQ=MONTHLY;BYMONTHDAY=13;COUNT=6')
    expect(ruleFromRepeat({ ...weekly, frequency: 'DAILY', interval: 2, ends: 'on', until: '2026-12-31' }, start)).toBe(
      'FREQ=DAILY;INTERVAL=2;UNTIL=20261231'
    )
    expect(ruleFromRepeat({ ...weekly, frequency: 'none' }, start)).toBeNull()
    expect(repeatFromRule('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;COUNT=4', start)).toMatchObject({
      frequency: 'WEEKLY',
      interval: 2,
      weekdays: [0, 4],
      ends: 'after',
      count: 4
    })
  })

  it('calls a weekday in the month’s last week the last one, so it stays last', () => {
    expect(weekdayPlace('2026-10-13')).toBe(2)
    expect(weekdayPlace('2026-10-30')).toBe(-1) // the last Friday
    expect(weekdayPlace('2026-10-28')).toBe(-1) // the 4th Wednesday is also the last: kept as last
    expect(weekdayPlace('2026-10-22')).toBe(4) // the 4th Thursday (the 29th is the 5th)
  })
})

describe('changing one occurrence of a repeating event', () => {
  const series = event({ id: 's', rrule: 'FREQ=WEEKLY;BYDAY=MO', exdates: ['2026-10-26T09:00'] })
  const [, second] = expand([series])

  it('makes an override for "this event"', () => {
    const moved = movedTimes(second, 60)
    expect(moved).toEqual({ start: '2026-10-12T10:00', end: '2026-10-12T11:00' })
    expect(planChange(second, series, [], moved, 'this')).toEqual([
      {
        kind: 'create',
        input: expect.objectContaining({
          ...moved,
          recurringEventId: 's',
          originalStart: '2026-10-12T09:00',
          title: 'Event'
        })
      }
    ])
  })

  it('moves the whole series, its weekdays and exclusions for "all events"', () => {
    const nextDay = movedTimes(second, 24 * 60 + 30)
    expect(planChange(second, series, [], nextDay, 'all')).toEqual([
      {
        kind: 'update',
        id: 's',
        updates: {
          start: '2026-10-06T09:30',
          end: '2026-10-06T10:30',
          exdates: ['2026-10-27T09:30'],
          rrule: 'FREQ=WEEKLY;BYDAY=TU'
        }
      }
    ])
  })

  it('changes a one-off event directly, and resizes by the end only', () => {
    const [once] = expand([event({ id: 'o' })])
    expect(planChange(once, null, [], movedTimes(once, 0, 30), 'this')).toEqual([
      { kind: 'update', id: 'o', updates: { start: '2026-10-05T09:00', end: '2026-10-05T10:30' } }
    ])
  })

  it('removes one occurrence, or the whole series', () => {
    expect(planDelete(second, series, 'this')).toEqual([
      { kind: 'update', id: 's', updates: { exdates: ['2026-10-26T09:00', '2026-10-12T09:00'] } }
    ])
    expect(planDelete(second, series, 'all')).toEqual([{ kind: 'delete', id: 's' }])
  })
})

describe('review fixes', () => {
  it('draws events by clock time on a day the clocks change', () => {
    // 8 Mar 2026 in New York: the clocks jump 02:00 → 03:00. A 10:00 event sits at the 10:00 line.
    const ny = event({ id: 'ny', start: '2026-03-08T10:00', end: '2026-03-08T11:00', timeZone: 'America/New_York' })
    const occurrences = expandEvents([ny], {
      from: Date.parse('2026-03-08T00:00:00Z'),
      to: Date.parse('2026-03-10T00:00:00Z'),
      viewZone: 'America/New_York'
    })
    const [placed] = layoutDay(occurrences, '2026-03-08', 'America/New_York')
    expect([placed.top, placed.height]).toEqual([600, 60])
  })

  it('knows which rules the repeat editor can show as they are', () => {
    expect(isEditableRule('FREQ=WEEKLY;BYDAY=MO', '2026-10-05T09:00')).toBe(true)
    expect(isEditableRule('FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=-1', '2026-10-05T09:00')).toBe(false)
    expect(isEditableRule('FREQ=MONTHLY;BYMONTHDAY=1,15', '2026-10-01T09:00')).toBe(false)
    expect(isEditableRule(null, '2026-10-05T09:00')).toBe(true)
  })

  const series = event({ id: 's', rrule: 'FREQ=WEEKLY;BYDAY=MO', exdates: ['2026-10-26T09:00'] })
  const override = event({
    id: 'o',
    start: '2026-10-13T10:00',
    end: '2026-10-13T11:00',
    recurringEventId: 's',
    originalStart: '2026-10-12T09:00',
    title: 'Offsite'
  })

  it('"all" on a changed occurrence changes the series and shows the change on that occurrence', () => {
    const [shown] = expand([series, override]).filter((o) => o.event.id === 'o')
    const steps = planChange(
      shown,
      series,
      [override],
      { title: 'Retro', start: '2026-10-13T11:00', end: '2026-10-13T12:00' },
      'all'
    )
    expect(steps).toEqual([
      { kind: 'update', id: 's', updates: { title: 'Retro' } },
      { kind: 'update', id: 'o', updates: { title: 'Retro', start: '2026-10-13T11:00', end: '2026-10-13T12:00' } }
    ])
  })

  it('moving the whole series moves its overrides’ occurrences too', () => {
    const [first] = expand([series, override])
    const steps = planChange(first, series, [override], movedTimes(first, 60), 'all')
    expect(steps).toEqual([
      expect.objectContaining({
        id: 's',
        updates: expect.objectContaining({ start: '2026-10-05T10:00', exdates: ['2026-10-26T10:00'] })
      }),
      { kind: 'update', id: 'o', updates: { originalStart: '2026-10-12T10:00' } }
    ])
  })

  it('making a whole series all day keeps its first date and turns its exclusions into dates', () => {
    const [, second] = expand([series])
    const steps = planChange(second, series, [], { allDay: true, start: '2026-10-12', end: '2026-10-13' }, 'all')
    expect(steps[0]).toEqual({
      kind: 'update',
      id: 's',
      updates: { allDay: true, start: '2026-10-05', end: '2026-10-06', exdates: ['2026-10-26'] }
    })
  })
})

describe('layoutFocus', () => {
  const at = (iso: string) => Date.parse(iso)
  const block = (start: string, end: string) => ({
    id: start,
    startMs: at(start),
    endMs: at(end),
    label: 'Focus',
    color: null
  })

  it('places focus sessions by clock time, cut at the day’s edges, never too thin to see', () => {
    const blocks = [
      block('2026-10-05T09:00:00Z', '2026-10-05T09:25:00Z'),
      block('2026-10-05T23:50:00Z', '2026-10-06T00:15:00Z'),
      block('2026-10-05T12:00:00Z', '2026-10-05T12:01:00Z'),
      block('2026-10-04T09:00:00Z', '2026-10-04T09:25:00Z')
    ]
    expect(layoutFocus(blocks, '2026-10-05', 'UTC').map(({ top, height }) => [top, height])).toEqual([
      [540, 25],
      [1430, 10],
      [720, 4]
    ])
    expect(layoutFocus(blocks, '2026-10-06', 'UTC').map(({ top, height }) => [top, height])).toEqual([[0, 15]])
  })
})

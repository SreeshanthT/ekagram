import { describe, expect, it } from 'vitest'
import type { CalendarEvent, FocusSession, Project, RecurrenceRule, Task } from '@ekagram/contract'
import { addDaysToIso, addMonthsToIso, bucketForDueDate, isOverdue, sortTasks } from './date'
import { isRecurrenceFinished, nextRecurrenceDate } from './recurrence'
import {
  bestStreak,
  bucketTotals,
  currentStreak,
  pomodoroTotalsByProject,
  streakBadges,
  taskCompletionRate,
  type StatsGranularity
} from './stats'
import { TimerMachine, type TimerSettings } from './timer'
import { expandEvents } from './event-occurrences'
import { wallTimeToInstant } from './zoned-time'

// Generates the golden fixtures in ../fixtures from the cases below and fails if the committed
// files differ. Other platforms (the Android app) replay the same JSON against their own port.
// After an intentional behaviour change run `npm run fixtures:update -w @ekagram/core` and commit
// the diff. See ../fixtures/README.md for the format.
//
// Every date-time input is local wall-clock time without an offset, so results don't depend on
// the machine's time zone.

const FORMAT_VERSION = 1

function fixture(description: string, cases: unknown): string {
  return JSON.stringify({ formatVersion: FORMAT_VERSION, description, cases }, null, 2) + '\n'
}

const task = (overrides: Partial<Task>): Task => ({
  id: 't',
  title: 'Task',
  dueDate: '2026-01-14',
  completed: false,
  createdAt: '2026-01-01T09:00:00',
  completedAt: null,
  estimatedPomodoros: 1,
  completedPomodoros: 0,
  priority: false,
  subtasks: [],
  recurrence: null,
  projectId: null,
  tags: [],
  order: 0,
  updatedAt: '2026-01-01T09:00:00',
  ...overrides
})

const session = (startedAt: string, durationSeconds = 1500): FocusSession => ({
  id: startedAt,
  taskId: null,
  startedAt,
  durationSeconds,
  updatedAt: startedAt
})

describe('golden fixtures', () => {
  it('dates.json', async () => {
    const addDays: [string, number][] = [
      ['2026-01-30', 3],
      ['2026-01-14', -1],
      ['2026-12-31', 1],
      ['2028-02-28', 1],
      ['2026-03-01', -1],
      ['2026-01-14', 0]
    ]
    const addMonths: [string, number][] = [
      ['2026-01-14', 1],
      ['2026-01-31', 1],
      ['2028-01-31', 1],
      ['2026-03-31', 1],
      ['2026-12-15', 1],
      ['2026-03-15', -1],
      ['2026-05-31', -3],
      ['2026-01-31', 13]
    ]
    const now = '2026-01-14T12:00:00'
    const dueDates = ['2025-12-31', '2026-01-13', '2026-01-14', '2026-01-15', '2026-01-16', '2026-01-21', '2026-01-22']
    const overdue: { now: string; completed: boolean; dueDate: string }[] = [
      { now, completed: false, dueDate: '2026-01-13' },
      { now, completed: true, dueDate: '2026-01-13' },
      { now, completed: false, dueDate: '2026-01-14' },
      { now: '2026-01-15T00:00:01', completed: false, dueDate: '2026-01-14' }
    ]
    const sortInput = [
      { id: 'low', priority: false, order: 1, dueDate: '2026-01-14' },
      { id: 'high', priority: true, order: 2, dueDate: '2026-01-20' },
      { id: 'earlierLow', priority: false, order: 1, dueDate: '2026-01-13' },
      { id: 'firstInOrder', priority: false, order: 0, dueDate: '2026-02-01' }
    ]

    await expect(
      fixture('Calendar-date arithmetic, due-date bucketing, overdue detection and task sorting.', {
        addDays: addDays.map(([date, days]) => ({ date, days, expected: addDaysToIso(date, days) })),
        addMonths: addMonths.map(([date, months]) => ({ date, months, expected: addMonthsToIso(date, months) })),
        bucketForDueDate: dueDates.map((dueDate) => ({
          now,
          dueDate,
          expected: bucketForDueDate(dueDate, new Date(now))
        })),
        isOverdue: overdue.map((c) => ({ ...c, expected: isOverdue(c, new Date(c.now)) })),
        sortTasks: [{ tasks: sortInput, expectedOrder: sortTasks(sortInput).map((t) => t.id) }]
      })
    ).toMatchFileSnapshot('../fixtures/dates.json')
  })

  it('recurrence.json', async () => {
    const next: [string, RecurrenceRule][] = [
      ['2026-01-14', { type: 'daily' }],
      ['2026-01-14', { type: 'weekly' }],
      ['2026-12-29', { type: 'weekly' }],
      ['2026-01-14', { type: 'monthly' }],
      ['2026-01-31', { type: 'monthly' }],
      ['2028-01-31', { type: 'monthly' }],
      ['2026-01-14', { type: 'custom', intervalDays: 10 }],
      ['2026-01-14', { type: 'custom' }],
      ['2026-01-14', { type: 'custom', intervalDays: 0 }]
    ]
    const finished: [string, RecurrenceRule][] = [
      ['2026-06-01', { type: 'daily' }],
      ['2026-06-01', { type: 'daily', endDate: '2026-06-01' }],
      ['2026-06-02', { type: 'daily', endDate: '2026-06-01' }],
      ['2026-06-02', { type: 'daily', endDate: null }]
    ]
    await expect(
      fixture('Next occurrence of a recurring task, and whether its series has ended.', {
        nextRecurrenceDate: next.map(([anchor, rule]) => ({
          anchor,
          rule,
          expected: nextRecurrenceDate(anchor, rule)
        })),
        isRecurrenceFinished: finished.map(([nextDueDate, rule]) => ({
          nextDueDate,
          rule,
          expected: isRecurrenceFinished(nextDueDate, rule)
        }))
      })
    ).toMatchFileSnapshot('../fixtures/recurrence.json')
  })

  it('stats.json', async () => {
    const now = '2026-01-14T12:00:00'
    const sessions = [
      session('2025-09-03T09:00:00', 1200),
      session('2025-12-30T22:30:00', 1500),
      session('2026-01-01T08:00:00', 1500),
      session('2026-01-02T08:00:00', 1500),
      session('2026-01-03T08:00:00', 1500),
      session('2026-01-04T08:00:00', 900),
      session('2026-01-12T07:15:00', 1500),
      session('2026-01-13T23:59:00', 600),
      session('2026-01-14T00:01:00', 1500),
      session('2026-01-14T10:00:00', 3000)
    ]
    const tasks = [
      task({
        id: 'a',
        dueDate: '2026-01-14',
        completed: true,
        projectId: 'p1',
        estimatedPomodoros: 3,
        completedPomodoros: 3
      }),
      task({ id: 'b', dueDate: '2026-01-14', projectId: 'p1', estimatedPomodoros: 2, completedPomodoros: 1 }),
      task({ id: 'c', dueDate: '2026-01-10', completed: true, projectId: 'p2', estimatedPomodoros: 5 }),
      task({ id: 'd', dueDate: '2025-12-20', completed: true, projectId: 'deleted' }),
      task({ id: 'e', dueDate: '2025-11-02', estimatedPomodoros: 4, completedPomodoros: 2 })
    ]
    const projects: Project[] = [
      { id: 'p1', name: 'Work', color: '#1e90ff', createdAt: '2026-01-01T09:00:00', updatedAt: '2026-01-01T09:00:00' },
      { id: 'p2', name: 'Study', color: '#32cd32', createdAt: '2026-01-01T09:00:00', updatedAt: '2026-01-01T09:00:00' }
    ]
    const granularities: StatsGranularity[] = ['day', 'week', 'month']
    const streakNows = ['2026-01-14T12:00:00', '2026-01-15T09:00:00', '2026-01-16T09:00:00']

    await expect(
      fixture(
        'Focus-time buckets, task completion rate, pomodoro totals by project, and streaks. Bucket keys: day = YYYY-MM-DD, week = first day of a rolling 7-day window ending today, month = YYYY-MM.',
        {
          now,
          sessions,
          tasks,
          projects,
          bucketTotals: granularities.map((granularity) => ({
            granularity,
            expected: bucketTotals(sessions, granularity, { now: new Date(now) })
          })),
          taskCompletionRate: granularities.map((granularity) => ({
            granularity,
            expected: taskCompletionRate(tasks, granularity, { now: new Date(now) })
          })),
          pomodoroTotalsByProject: pomodoroTotalsByProject(tasks, projects),
          currentStreak: streakNows.map((n) => ({ now: n, expected: currentStreak(sessions, new Date(n)) })),
          bestStreak: bestStreak(sessions),
          streakBadges: streakBadges(sessions)
        }
      )
    ).toMatchFileSnapshot('../fixtures/stats.json')
  })

  it('timer.json', async () => {
    type Step =
      | { at: number; action: 'start'; taskId: string | null }
      | { at: number; action: 'pause' | 'resume' | 'complete' | 'reset' | 'check' }
      | { at: number; action: 'settings'; settings: Partial<TimerSettings> }

    const base: TimerSettings = {
      workDurationMin: 25,
      shortBreakDurationMin: 5,
      longBreakDurationMin: 15,
      sessionsBeforeLongBreak: 2,
      countMode: 'countdown'
    }
    const scenarios: { name: string; settings: TimerSettings; steps: Step[] }[] = [
      {
        name: 'countdown cycle: work, short break, work, long break',
        settings: base,
        steps: [
          { at: 0, action: 'start', taskId: 'task-1' },
          { at: 0.4, action: 'check' },
          { at: 600, action: 'check' },
          { at: 1500, action: 'complete' },
          { at: 1800, action: 'complete' },
          { at: 3300, action: 'complete' },
          { at: 3301, action: 'check' }
        ]
      },
      {
        name: 'pause excludes paused time; skipping while paused stays paused',
        settings: base,
        steps: [
          { at: 0, action: 'start', taskId: null },
          { at: 100, action: 'pause' },
          { at: 700, action: 'check' },
          { at: 700, action: 'resume' },
          { at: 750, action: 'check' },
          { at: 800, action: 'pause' },
          { at: 900, action: 'complete' },
          { at: 1000, action: 'check' },
          { at: 1000, action: 'resume' },
          { at: 1060, action: 'check' }
        ]
      },
      {
        name: 'countup never becomes due and logs the real elapsed time',
        settings: { ...base, countMode: 'countup' },
        steps: [
          { at: 0, action: 'start', taskId: 'task-2' },
          { at: 5000, action: 'check' },
          { at: 5000.9, action: 'complete' },
          { at: 5010, action: 'check' }
        ]
      },
      {
        name: 'settings changes apply from the next phase; reset keeps the session count',
        settings: base,
        steps: [
          { at: 0, action: 'start', taskId: null },
          { at: 10, action: 'settings', settings: { workDurationMin: 50, shortBreakDurationMin: 10 } },
          { at: 20, action: 'check' },
          { at: 1500, action: 'complete' },
          { at: 1500, action: 'reset' },
          { at: 1600, action: 'check' }
        ]
      }
    ]

    const startEpochMs = Date.UTC(2026, 0, 14, 9, 0, 0)
    const results = scenarios.map(({ name, settings: initial, steps }) => {
      let settings = initial
      const machine = new TimerMachine(settings)
      return {
        name,
        settings: initial,
        steps: steps.map((step) => {
          const now = startEpochMs + step.at * 1000
          let transition: unknown
          switch (step.action) {
            case 'start':
              machine.start(step.taskId, settings, now)
              break
            case 'pause':
              machine.pause(now)
              break
            case 'resume':
              machine.resume(now)
              break
            case 'complete':
              transition = machine.completePhase(settings, now)
              break
            case 'reset':
              machine.reset(settings)
              break
            case 'settings':
              settings = { ...settings, ...step.settings }
              break
          }
          return {
            ...step,
            ...(transition !== undefined ? { expectedTransition: transition } : {}),
            expectedDue: machine.isPhaseDue(now),
            expectedState: machine.getState(now)
          }
        })
      }
    })

    await expect(
      fixture(
        'Timer state machine scenarios. `at` is seconds after startEpochMs; after applying each step, the state and isPhaseDue at that instant must equal the expected values. `complete` also yields a transition (null focus for breaks).',
        { startEpochMs, scenarios: results }
      )
    ).toMatchFileSnapshot('../fixtures/timer.json')
  })

  it('event-recurrence.json', async () => {
    const base = {
      notes: '',
      allDay: false,
      exdates: [],
      recurringEventId: null,
      originalStart: null,
      reminders: [],
      color: null,
      projectId: null,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z'
    }
    const ev = (id: string, fields: Partial<CalendarEvent>): CalendarEvent =>
      ({ ...base, id, title: id, rrule: null, timeZone: 'Europe/London', ...fields }) as CalendarEvent
    const timed = (id: string, start: string, minutes: number, rrule: string | null, timeZone = 'Europe/London') =>
      ev(id, {
        start,
        end: new Date(Date.parse(`${start}:00Z`) + minutes * 60_000).toISOString().slice(0, 16),
        rrule,
        timeZone
      })
    const cases: { name: string; events: CalendarEvent[]; from: string; to: string; viewZone: string }[] = [
      {
        name: 'daily with COUNT',
        events: [timed('daily', '2026-10-01T09:00', 30, 'FREQ=DAILY;COUNT=5')],
        from: '2026-10-01T00:00:00Z',
        to: '2026-10-31T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'daily, every 3rd day, UNTIL a date',
        events: [timed('d3', '2026-10-01T07:00', 60, 'FREQ=DAILY;INTERVAL=3;UNTIL=20261015')],
        from: '2026-10-01T00:00:00Z',
        to: '2026-11-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'daily UNTIL an instant (inclusive)',
        events: [timed('du', '2026-10-05T09:00', 60, 'FREQ=DAILY;UNTIL=20261006T080000Z')],
        from: '2026-10-01T00:00:00Z',
        to: '2026-11-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'weekly across the end of summer time (London)',
        events: [timed('wk', '2026-10-19T09:00', 15, 'FREQ=WEEKLY;COUNT=3')],
        from: '2026-10-01T00:00:00Z',
        to: '2026-12-01T00:00:00Z',
        viewZone: 'Europe/London'
      },
      {
        name: 'weekly across the start of summer time (New York)',
        events: [timed('ny', '2026-03-01T09:00', 60, 'FREQ=WEEKLY;COUNT=3', 'America/New_York')],
        from: '2026-02-01T00:00:00Z',
        to: '2026-04-01T00:00:00Z',
        viewZone: 'America/New_York'
      },
      {
        name: 'weekly in a skipped hour (New York, 8 Mar)',
        events: [timed('gap', '2026-03-01T02:30', 30, 'FREQ=WEEKLY;COUNT=2', 'America/New_York')],
        from: '2026-02-01T00:00:00Z',
        to: '2026-04-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'weekly in a repeated hour (New York, 1 Nov)',
        events: [timed('overlap', '2026-10-25T01:30', 30, 'FREQ=WEEKLY;COUNT=2', 'America/New_York')],
        from: '2026-10-01T00:00:00Z',
        to: '2026-12-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'weekly BYDAY=MO,WE,FR',
        events: [timed('mwf', '2026-10-05T09:00', 60, 'FREQ=WEEKLY;BYDAY=MO,WE,FR')],
        from: '2026-10-05T00:00:00Z',
        to: '2026-10-19T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'every other Tuesday, weeks starting Sunday',
        events: [timed('tu2', '2026-10-06T09:00', 60, 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;WKST=SU')],
        from: '2026-10-01T00:00:00Z',
        to: '2026-12-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'monthly on the 31st (skips shorter months)',
        events: [timed('m31', '2026-01-31T09:00', 60, 'FREQ=MONTHLY;BYMONTHDAY=31')],
        from: '2026-01-01T00:00:00Z',
        to: '2026-09-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'monthly on the last day',
        events: [timed('mlast', '2026-01-31T09:00', 60, 'FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=4')],
        from: '2026-01-01T00:00:00Z',
        to: '2027-01-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'monthly on the last Friday',
        events: [timed('mfri', '2026-01-30T09:00', 60, 'FREQ=MONTHLY;BYDAY=-1FR;COUNT=6')],
        from: '2026-01-01T00:00:00Z',
        to: '2027-01-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'monthly on the second Tuesday',
        events: [timed('m2tu', '2026-01-13T09:00', 60, 'FREQ=MONTHLY;BYDAY=2TU;COUNT=6')],
        from: '2026-01-01T00:00:00Z',
        to: '2027-01-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'monthly on the last weekday (BYSETPOS)',
        events: [timed('mwd', '2026-01-30T09:00', 60, 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=6')],
        from: '2026-01-01T00:00:00Z',
        to: '2027-01-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'yearly on its date',
        events: [timed('y', '2026-03-15T09:00', 60, 'FREQ=YEARLY;COUNT=3')],
        from: '2026-01-01T00:00:00Z',
        to: '2030-01-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'yearly on 29 February',
        events: [timed('leap', '2024-02-29T09:00', 60, 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29')],
        from: '2024-01-01T00:00:00Z',
        to: '2033-01-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'yearly on the last Thursday of November',
        events: [timed('thx', '2026-11-26T12:00', 120, 'FREQ=YEARLY;BYMONTH=11;BYDAY=-1TH;COUNT=3')],
        from: '2026-01-01T00:00:00Z',
        to: '2030-01-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'yearly on the 20th Monday',
        events: [timed('y20', '2026-05-18T09:00', 60, 'FREQ=YEARLY;BYDAY=20MO;COUNT=2')],
        from: '2026-01-01T00:00:00Z',
        to: '2028-01-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'yearly BYMONTHDAY runs through every month',
        events: [timed('ymd', '2026-03-15T09:00', 60, 'FREQ=YEARLY;BYMONTHDAY=15;COUNT=4')],
        from: '2026-01-01T00:00:00Z',
        to: '2027-01-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'the event’s own start counts first even off the rule',
        events: [timed('off', '2026-10-06T09:00', 60, 'FREQ=WEEKLY;BYDAY=MO;COUNT=3')],
        from: '2026-10-01T00:00:00Z',
        to: '2026-12-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'an override whose occurrence no longer exists is hidden',
        events: [
          ev('moved-series', {
            start: '2026-10-05T10:00',
            end: '2026-10-05T10:30',
            rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=4'
          }),
          ev('stale', {
            start: '2026-10-20T09:00',
            end: '2026-10-20T09:30',
            recurringEventId: 'moved-series',
            originalStart: '2026-10-19T09:00'
          })
        ],
        from: '2026-10-01T00:00:00Z',
        to: '2026-11-01T00:00:00Z',
        viewZone: 'UTC'
      },
      {
        name: 'removed occurrences and an override',
        events: [
          ev('series', {
            start: '2026-10-05T09:00',
            end: '2026-10-05T09:30',
            rrule: 'FREQ=WEEKLY;BYDAY=MO',
            exdates: ['2026-10-12T09:00']
          }),
          ev('moved', {
            start: '2026-10-20T10:00',
            end: '2026-10-20T10:30',
            recurringEventId: 'series',
            originalStart: '2026-10-19T09:00'
          })
        ],
        from: '2026-10-01T00:00:00Z',
        to: '2026-11-01T00:00:00Z',
        viewZone: 'Europe/London'
      },
      {
        name: 'all-day, two days, yearly, seen from New York',
        events: [
          ev('holiday', {
            allDay: true,
            start: '2026-12-24',
            end: '2026-12-26',
            timeZone: 'UTC',
            rrule: 'FREQ=YEARLY;COUNT=2'
          })
        ],
        from: '2026-01-01T00:00:00Z',
        to: '2029-01-01T00:00:00Z',
        viewZone: 'America/New_York'
      },
      {
        name: 'a one-off event in another zone',
        events: [timed('once', '2026-10-05T09:00', 90, null, 'Asia/Kolkata')],
        from: '2026-10-01T00:00:00Z',
        to: '2026-11-01T00:00:00Z',
        viewZone: 'UTC'
      }
    ]
    await expect(
      fixture(
        'Occurrences of calendar events in a range: RRULE expansion in the event’s own wall time and zone, exdates and overrides.',
        {
          wallTimeToInstant: [
            ['2026-01-15T09:00', 'Europe/London'],
            ['2026-07-15T09:00', 'Europe/London'],
            ['2026-10-05T09:00', 'Asia/Kolkata'],
            ['2026-03-08T02:30', 'America/New_York'],
            ['2026-11-01T01:30', 'America/New_York']
          ].map(([wall, timeZone]) => ({
            wall,
            timeZone,
            expected: new Date(wallTimeToInstant(wall, timeZone)).toISOString()
          })),
          expandEvents: cases.map(({ name, events, from, to, viewZone }) => ({
            name,
            events,
            range: { from, to, viewZone },
            expected: expandEvents(events, { from: Date.parse(from), to: Date.parse(to), viewZone }).map((o) => ({
              eventId: o.event.id,
              seriesId: o.seriesId,
              occurrenceKey: o.occurrenceKey,
              allDay: o.allDay,
              start: new Date(o.startMs).toISOString(),
              end: new Date(o.endMs).toISOString(),
              startDate: o.startDate,
              endDate: o.endDate
            }))
          }))
        }
      )
    ).toMatchFileSnapshot('../fixtures/event-recurrence.json')
  })
})

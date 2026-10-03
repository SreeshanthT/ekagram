import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarEvent, FocusSession, Project, Task } from '@ekagram/contract'
import {
  bestStreak,
  bucketTotals,
  currentStreak,
  focusTotalsByEvent,
  groupSessionsByDay,
  NO_PROJECT_ID,
  pomodoroTotalsByProject,
  pomodoroTotalsByTask,
  streakBadges,
  taskCompletionRate
} from './stats'

function makeSession(overrides: Partial<FocusSession>): FocusSession {
  return {
    id: overrides.id ?? Math.random().toString(36),
    taskId: null,
    startedAt: '2026-01-14T09:00:00',
    durationSeconds: 1500,
    updatedAt: '2026-01-14T09:25:00',
    ...overrides
  }
}

function makeTask(overrides: Partial<Task>): Task {
  return {
    id: overrides.id ?? Math.random().toString(36),
    title: 'Task',
    dueDate: '2026-01-14',
    completed: false,
    createdAt: new Date().toISOString(),
    completedAt: null,
    estimatedPomodoros: 1,
    completedPomodoros: 0,
    priority: false,
    subtasks: [],
    recurrence: null,
    projectId: null,
    tags: [],
    order: 0,
    updatedAt: new Date().toISOString(),
    ...overrides
  }
}

function makeProject(overrides: Partial<Project>): Project {
  return {
    id: overrides.id ?? Math.random().toString(36),
    name: 'Project',
    color: '#000000',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides
  }
}

// Fixed "now" so bucketing/streaks are deterministic: Wednesday 2026-01-14.
const FIXED_NOW = new Date('2026-01-14T12:00:00')

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(FIXED_NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('groupSessionsByDay', () => {
  it('sums durations per calendar day', () => {
    const days = groupSessionsByDay([
      makeSession({ startedAt: '2026-01-14T01:00:00', durationSeconds: 600 }),
      makeSession({ startedAt: '2026-01-14T20:00:00', durationSeconds: 900 }),
      makeSession({ startedAt: '2026-01-13T10:00:00', durationSeconds: 300 })
    ])
    expect(days.get('2026-01-14')).toBe(1500)
    expect(days.get('2026-01-13')).toBe(300)
  })
})

describe('bucketTotals', () => {
  it('returns the last 7 days ending today, zero-filled where no sessions exist', () => {
    const buckets = bucketTotals([makeSession({ startedAt: '2026-01-14T01:00:00', durationSeconds: 1200 })], 'day')
    expect(buckets).toHaveLength(7)
    expect(buckets[buckets.length - 1].totalSeconds).toBe(1200)
    expect(buckets[0].totalSeconds).toBe(0)
  })

  it('aggregates by rolling 7-day week windows', () => {
    const buckets = bucketTotals(
      [
        makeSession({ startedAt: '2026-01-14T01:00:00', durationSeconds: 500 }),
        makeSession({ startedAt: '2026-01-10T01:00:00', durationSeconds: 700 })
      ],
      'week'
    )
    expect(buckets).toHaveLength(8)
    expect(buckets[buckets.length - 1].totalSeconds).toBe(1200)
  })

  it('keys day buckets by ISO date, week buckets by their first day, month buckets by YYYY-MM', () => {
    expect(bucketTotals([], 'day', { count: 2 }).map((b) => b.key)).toEqual(['2026-01-13', '2026-01-14'])
    expect(bucketTotals([], 'week', { count: 2 }).map((b) => b.key)).toEqual(['2026-01-01', '2026-01-08'])
    expect(bucketTotals([], 'month', { count: 2 }).map((b) => b.key)).toEqual(['2025-12', '2026-01'])
  })

  it('uses an injected clock instead of the system time', () => {
    const buckets = bucketTotals([makeSession({ startedAt: '2025-06-30T09:00:00', durationSeconds: 60 })], 'day', {
      now: new Date('2025-06-30T18:00:00')
    })
    expect(buckets.at(-1)).toEqual({ key: '2025-06-30', totalSeconds: 60 })
  })

  it('aggregates by calendar month', () => {
    const buckets = bucketTotals([makeSession({ startedAt: '2026-01-05T01:00:00', durationSeconds: 800 })], 'month')
    expect(buckets).toHaveLength(6)
    expect(buckets[buckets.length - 1].totalSeconds).toBe(800)
  })
})

describe('taskCompletionRate', () => {
  it('buckets tasks by dueDate and counts completion', () => {
    const tasks = [
      makeTask({ dueDate: '2026-01-14', completed: true }),
      makeTask({ dueDate: '2026-01-14', completed: false })
    ]
    const buckets = taskCompletionRate(tasks, 'day')
    const todayBucket = buckets[buckets.length - 1]
    expect(todayBucket.total).toBe(2)
    expect(todayBucket.completed).toBe(1)
  })

  it('reports zero total for buckets with no tasks due', () => {
    const buckets = taskCompletionRate([], 'day')
    expect(buckets.every((b) => b.total === 0 && b.completed === 0)).toBe(true)
  })
})

describe('pomodoroTotalsByTask', () => {
  it('sorts by estimated pomodoros descending and limits results', () => {
    const tasks = [
      makeTask({ id: 'a', title: 'A', estimatedPomodoros: 2, completedPomodoros: 1 }),
      makeTask({ id: 'b', title: 'B', estimatedPomodoros: 5, completedPomodoros: 3 })
    ]
    const totals = pomodoroTotalsByTask(tasks, 1)
    expect(totals).toEqual([{ id: 'b', name: 'B', completed: 3, estimated: 5 }])
  })
})

describe('pomodoroTotalsByProject', () => {
  it('groups by project and buckets projectless tasks under NO_PROJECT_ID with a null name', () => {
    const project = makeProject({ id: 'p1', name: 'Work' })
    const tasks = [
      makeTask({ projectId: 'p1', estimatedPomodoros: 3, completedPomodoros: 2 }),
      makeTask({ projectId: 'p1', estimatedPomodoros: 1, completedPomodoros: 1 }),
      makeTask({ projectId: null, estimatedPomodoros: 4, completedPomodoros: 0 })
    ]
    const totals = pomodoroTotalsByProject(tasks, [project])
    expect(totals).toContainEqual({ id: 'p1', name: 'Work', completed: 3, estimated: 4 })
    expect(totals).toContainEqual({ id: NO_PROJECT_ID, name: null, completed: 0, estimated: 4 })
  })

  it('folds tasks whose project was deleted into the single no-project group', () => {
    const tasks = [
      makeTask({ projectId: 'deleted-1', estimatedPomodoros: 2, completedPomodoros: 1 }),
      makeTask({ projectId: 'deleted-2', estimatedPomodoros: 1, completedPomodoros: 0 }),
      makeTask({ projectId: null, estimatedPomodoros: 1, completedPomodoros: 1 })
    ]
    expect(pomodoroTotalsByProject(tasks, [])).toEqual([{ id: NO_PROJECT_ID, name: null, completed: 2, estimated: 4 }])
  })
})

describe('currentStreak', () => {
  it('is 0 with no sessions', () => {
    expect(currentStreak([])).toBe(0)
  })

  it('counts consecutive days ending today', () => {
    const sessions = [
      makeSession({ startedAt: '2026-01-14T01:00:00' }),
      makeSession({ startedAt: '2026-01-13T01:00:00' }),
      makeSession({ startedAt: '2026-01-12T01:00:00' }),
      makeSession({ startedAt: '2026-01-10T01:00:00' })
    ]
    expect(currentStreak(sessions)).toBe(3)
  })

  it('still counts an in-progress streak when today has no session yet, anchored to yesterday', () => {
    const sessions = [
      makeSession({ startedAt: '2026-01-13T01:00:00' }),
      makeSession({ startedAt: '2026-01-12T01:00:00' })
    ]
    expect(currentStreak(sessions)).toBe(2)
  })

  it('uses an injected clock instead of the system time', () => {
    const sessions = [
      makeSession({ startedAt: '2025-03-01T09:00:00' }),
      makeSession({ startedAt: '2025-03-02T09:00:00' })
    ]
    expect(currentStreak(sessions, new Date('2025-03-02T20:00:00'))).toBe(2)
  })

  it('is 0 when the most recent session is more than a day old', () => {
    expect(currentStreak([makeSession({ startedAt: '2026-01-10T01:00:00' })])).toBe(0)
  })
})

describe('bestStreak', () => {
  it('finds the longest consecutive run across all history, not just the current one', () => {
    const sessions = [
      makeSession({ startedAt: '2026-01-01T01:00:00' }),
      makeSession({ startedAt: '2026-01-02T01:00:00' }),
      makeSession({ startedAt: '2026-01-03T01:00:00' }),
      makeSession({ startedAt: '2026-01-04T01:00:00' }),
      makeSession({ startedAt: '2026-01-14T01:00:00' })
    ]
    expect(bestStreak(sessions)).toBe(4)
  })

  it('is 0 with no sessions', () => {
    expect(bestStreak([])).toBe(0)
  })
})

describe('streakBadges', () => {
  it('unlocks every milestone at or below the best streak, and none above it', () => {
    const sessions = [
      makeSession({ startedAt: '2026-01-01T01:00:00' }),
      makeSession({ startedAt: '2026-01-02T01:00:00' }),
      makeSession({ startedAt: '2026-01-03T01:00:00' }),
      makeSession({ startedAt: '2026-01-04T01:00:00' }),
      makeSession({ startedAt: '2026-01-05T01:00:00' }),
      makeSession({ startedAt: '2026-01-06T01:00:00' }),
      makeSession({ startedAt: '2026-01-07T01:00:00' })
    ]
    const badges = streakBadges(sessions)
    expect(badges.find((b) => b.threshold === 3)?.unlocked).toBe(true)
    expect(badges.find((b) => b.threshold === 7)?.unlocked).toBe(true)
    expect(badges.find((b) => b.threshold === 14)?.unlocked).toBe(false)
  })

  it('unlocks nothing with no sessions', () => {
    expect(streakBadges([]).every((b) => !b.unlocked)).toBe(true)
  })
})

describe('focusTotalsByEvent', () => {
  const event = (id: string, title: string, recurringEventId: string | null = null) =>
    ({ id, title, recurringEventId }) as CalendarEvent

  it('totals time-blocked focus per event, a series with its changed occurrences, most first', () => {
    const events = [
      event('standup', 'Standup'),
      event('standup-mon', 'Standup (moved)', 'standup'),
      event('write', 'Write')
    ]
    const totals = focusTotalsByEvent(
      [
        makeSession({ eventId: 'standup', durationSeconds: 600 }),
        makeSession({ eventId: 'standup-mon', durationSeconds: 600 }),
        makeSession({ eventId: 'write', durationSeconds: 1500 }),
        makeSession({ eventId: null, durationSeconds: 9000 }),
        makeSession({ durationSeconds: 9000 })
      ],
      events
    )
    expect(totals).toEqual([
      { id: 'write', title: 'Write', totalSeconds: 1500, sessions: 1 },
      { id: 'standup', title: 'Standup', totalSeconds: 1200, sessions: 2 }
    ])
  })

  it('keeps focus for a deleted event, untitled', () => {
    expect(focusTotalsByEvent([makeSession({ eventId: 'gone', durationSeconds: 60 })], [])).toEqual([
      { id: 'gone', title: null, totalSeconds: 60, sessions: 1 }
    ])
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addDaysToIso,
  addMonthsToIso,
  bucketForDueDate,
  groupTasksByDate,
  isOverdue,
  isToday,
  plannedDefaultIso,
  sortTasks,
  thisWeekDefaultIso,
  todayIso,
  tomorrowIso
} from './date'
import type { Task } from '@ekagram/contract'

function makeTask(overrides: Partial<Task>): Task {
  return {
    id: overrides.id ?? Math.random().toString(36),
    title: 'Task',
    dueDate: todayIso(),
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

// Fixed "now" so date bucketing is deterministic: Wednesday 2026-01-14.
const FIXED_NOW = new Date('2026-01-14T12:00:00')

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(FIXED_NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('todayIso / tomorrowIso', () => {
  it('reflects the current system date', () => {
    expect(todayIso()).toBe('2026-01-14')
    expect(tomorrowIso()).toBe('2026-01-15')
  })
})

describe('injected clock', () => {
  it('uses the given "now" instead of the system time', () => {
    const now = new Date('2030-12-31T23:30:00')
    expect(todayIso(now)).toBe('2030-12-31')
    expect(tomorrowIso(now)).toBe('2031-01-01')
    expect(isOverdue({ completed: false, dueDate: '2030-12-30' }, now)).toBe(true)
    expect(bucketForDueDate('2031-01-01', now)).toBe('tomorrow')
    expect(groupTasksByDate([makeTask({ id: 'x', dueDate: '2031-01-05' })], now).thisWeek.map((t) => t.id)).toEqual([
      'x'
    ])
  })

  it('computes the quick-add defaults so they land in the matching view', () => {
    const now = new Date('2026-01-14T12:00:00')
    expect(bucketForDueDate(thisWeekDefaultIso(now), now)).toBe('thisWeek')
    expect(bucketForDueDate(plannedDefaultIso(now), now)).toBe('planned')
  })
})

describe('addDaysToIso', () => {
  it('adds days without drifting across month boundaries', () => {
    expect(addDaysToIso('2026-01-30', 3)).toBe('2026-02-02')
  })

  it('supports negative offsets', () => {
    expect(addDaysToIso('2026-01-14', -1)).toBe('2026-01-13')
  })
})

describe('addMonthsToIso', () => {
  it('adds months, keeping the same day of month when it exists in the target month', () => {
    expect(addMonthsToIso('2026-01-14', 1)).toBe('2026-02-14')
  })

  it('clamps to the target month’s last day instead of overflowing (Jan 31 + 1 month)', () => {
    expect(addMonthsToIso('2026-01-31', 1)).toBe('2026-02-28')
  })

  it('clamps to Feb 29 in a leap year', () => {
    expect(addMonthsToIso('2028-01-31', 1)).toBe('2028-02-29')
  })

  it('clamps correctly across other short months too (Mar 31 + 1 month)', () => {
    expect(addMonthsToIso('2026-03-31', 1)).toBe('2026-04-30')
  })

  it('rolls over year boundaries', () => {
    expect(addMonthsToIso('2026-12-15', 1)).toBe('2027-01-15')
  })

  it('supports negative offsets', () => {
    expect(addMonthsToIso('2026-03-15', -1)).toBe('2026-02-15')
  })
})

describe('isToday', () => {
  it('is true for a timestamp on the current date', () => {
    expect(isToday('2026-01-14T08:00:00')).toBe(true)
  })

  it('is false for a timestamp on a different date', () => {
    expect(isToday('2026-01-13T23:59:59')).toBe(false)
  })
})

describe('isOverdue', () => {
  it('is true for an incomplete task due before today', () => {
    expect(isOverdue({ completed: false, dueDate: '2026-01-13' })).toBe(true)
  })

  it('is false for a completed task due before today', () => {
    expect(isOverdue({ completed: true, dueDate: '2026-01-13' })).toBe(false)
  })

  it('is false for a task due today or later', () => {
    expect(isOverdue({ completed: false, dueDate: '2026-01-14' })).toBe(false)
    expect(isOverdue({ completed: false, dueDate: '2026-01-15' })).toBe(false)
  })
})

describe('groupTasksByDate', () => {
  it('buckets overdue tasks into today so nothing gets lost', () => {
    const overdue = makeTask({ dueDate: '2026-01-10' })
    const groups = groupTasksByDate([overdue])
    expect(groups.today).toContain(overdue)
  })

  it('buckets tasks into today/tomorrow/thisWeek/planned', () => {
    const today = makeTask({ id: 'today', dueDate: '2026-01-14' })
    const tomorrow = makeTask({ id: 'tomorrow', dueDate: '2026-01-15' })
    const thisWeek = makeTask({ id: 'thisWeek', dueDate: '2026-01-18' })
    const planned = makeTask({ id: 'planned', dueDate: '2026-02-01' })

    const groups = groupTasksByDate([today, tomorrow, thisWeek, planned])

    expect(groups.today.map((t) => t.id)).toEqual(['today'])
    expect(groups.tomorrow.map((t) => t.id)).toEqual(['tomorrow'])
    expect(groups.thisWeek.map((t) => t.id)).toEqual(['thisWeek'])
    expect(groups.planned.map((t) => t.id)).toEqual(['planned'])
  })
})

describe('sortTasks', () => {
  it('sorts priority tasks first, then by manual order, then by due date', () => {
    const low = makeTask({ id: 'low', priority: false, order: 1, dueDate: '2026-01-14' })
    const high = makeTask({ id: 'high', priority: true, order: 2, dueDate: '2026-01-20' })
    const earlierLow = makeTask({ id: 'earlierLow', priority: false, order: 1, dueDate: '2026-01-13' })

    const sorted = sortTasks([low, high, earlierLow])

    expect(sorted.map((t) => t.id)).toEqual(['high', 'earlierLow', 'low'])
  })
})

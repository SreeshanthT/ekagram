import type { FocusSession, Project, Task } from '@ekagram/contract'
import { addDaysToIso, todayIso, toIsoDate } from './dateGroups'

export type StatsGranularity = 'day' | 'week' | 'month'

export const BUCKET_COUNTS: Record<StatsGranularity, number> = { day: 7, week: 8, month: 6 }

export interface BucketTotal {
  label: string
  totalSeconds: number
}

export interface CompletionBucket {
  label: string
  completed: number
  total: number
}

export interface PomodoroTotal {
  id: string
  name: string
  completed: number
  estimated: number
}

const NO_PROJECT_ID = 'none'

/** Day-key (YYYY-MM-DD) -> total focus seconds logged that day. */
export function groupSessionsByDay(sessions: FocusSession[]): Map<string, number> {
  const totals = new Map<string, number>()
  for (const session of sessions) {
    const key = toIsoDate(new Date(session.startedAt))
    totals.set(key, (totals.get(key) ?? 0) + session.durationSeconds)
  }
  return totals
}

function sessionMonthKey(startedAt: string): string {
  const d = new Date(startedAt)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function lastNDayKeys(count: number): string[] {
  const keys: string[] = []
  for (let i = count - 1; i >= 0; i--) keys.push(addDaysToIso(todayIso(), -i))
  return keys
}

function lastNWeekRanges(count: number): { startIso: string; endIso: string }[] {
  const ranges: { startIso: string; endIso: string }[] = []
  for (let i = count - 1; i >= 0; i--) {
    const endIso = addDaysToIso(todayIso(), -7 * i)
    const startIso = addDaysToIso(endIso, -6)
    ranges.push({ startIso, endIso })
  }
  return ranges
}

function lastNMonthKeys(count: number): string[] {
  const now = new Date()
  const keys: string[] = []
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
  }
  return keys
}

function dayLabel(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short' })
}

function weekLabel(startIso: string): string {
  return new Date(`${startIso}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function monthLabel(monthKey: string): string {
  return new Date(`${monthKey}-01T00:00:00`).toLocaleDateString(undefined, { month: 'short' })
}

/** Focus time totals for the last `count` buckets at the given granularity, ending now. */
export function bucketTotals(
  sessions: FocusSession[],
  granularity: StatsGranularity,
  count = BUCKET_COUNTS[granularity]
): BucketTotal[] {
  if (granularity === 'month') {
    const totals = new Map<string, number>()
    for (const s of sessions) {
      const key = sessionMonthKey(s.startedAt)
      totals.set(key, (totals.get(key) ?? 0) + s.durationSeconds)
    }
    return lastNMonthKeys(count).map((key) => ({ label: monthLabel(key), totalSeconds: totals.get(key) ?? 0 }))
  }

  const dayTotals = groupSessionsByDay(sessions)

  if (granularity === 'week') {
    return lastNWeekRanges(count).map(({ startIso, endIso }) => {
      let total = 0
      for (const [day, seconds] of dayTotals) {
        if (day >= startIso && day <= endIso) total += seconds
      }
      return { label: weekLabel(startIso), totalSeconds: total }
    })
  }

  return lastNDayKeys(count).map((key) => ({ label: dayLabel(key), totalSeconds: dayTotals.get(key) ?? 0 }))
}

/** Task completion rate (completed vs. total due) for the last `count` buckets, keyed by dueDate. */
export function taskCompletionRate(
  tasks: Task[],
  granularity: StatsGranularity,
  count = BUCKET_COUNTS[granularity]
): CompletionBucket[] {
  if (granularity === 'month') {
    const totals = new Map<string, { completed: number; total: number }>()
    for (const t of tasks) {
      const key = t.dueDate.slice(0, 7)
      const entry = totals.get(key) ?? { completed: 0, total: 0 }
      entry.total += 1
      if (t.completed) entry.completed += 1
      totals.set(key, entry)
    }
    return lastNMonthKeys(count).map((key) => ({
      label: monthLabel(key),
      ...(totals.get(key) ?? { completed: 0, total: 0 })
    }))
  }

  if (granularity === 'week') {
    return lastNWeekRanges(count).map(({ startIso, endIso }) => {
      let completed = 0
      let total = 0
      for (const t of tasks) {
        if (t.dueDate >= startIso && t.dueDate <= endIso) {
          total += 1
          if (t.completed) completed += 1
        }
      }
      return { label: weekLabel(startIso), completed, total }
    })
  }

  return lastNDayKeys(count).map((key) => {
    let completed = 0
    let total = 0
    for (const t of tasks) {
      if (t.dueDate === key) {
        total += 1
        if (t.completed) completed += 1
      }
    }
    return { label: dayLabel(key), completed, total }
  })
}

/** Top tasks by estimated pomodoros, completed vs. estimated. */
export function pomodoroTotalsByTask(tasks: Task[], limit = 10): PomodoroTotal[] {
  return [...tasks]
    .sort((a, b) => b.estimatedPomodoros - a.estimatedPomodoros)
    .slice(0, limit)
    .map((t) => ({ id: t.id, name: t.title, completed: t.completedPomodoros, estimated: t.estimatedPomodoros }))
}

/** Pomodoros completed vs. estimated, grouped by project (tasks without a project bucket under "No project"). */
export function pomodoroTotalsByProject(tasks: Task[], projects: Project[]): PomodoroTotal[] {
  const nameById = new Map(projects.map((p) => [p.id, p.name]))
  const totals = new Map<string, { completed: number; estimated: number }>()
  for (const t of tasks) {
    const key = t.projectId ?? NO_PROJECT_ID
    const entry = totals.get(key) ?? { completed: 0, estimated: 0 }
    entry.completed += t.completedPomodoros
    entry.estimated += t.estimatedPomodoros
    totals.set(key, entry)
  }
  return [...totals.entries()]
    .map(([id, { completed, estimated }]) => ({
      id,
      name: id === NO_PROJECT_ID ? 'No project' : (nameById.get(id) ?? 'No project'),
      completed,
      estimated
    }))
    .sort((a, b) => b.estimated - a.estimated)
}

/** Consecutive days with >=1 focus session, ending today (or yesterday, so today-in-progress doesn't reset it). */
export function currentStreak(sessions: FocusSession[]): number {
  const days = groupSessionsByDay(sessions)
  if (days.size === 0) return 0
  let cursor = todayIso()
  if (!days.has(cursor)) cursor = addDaysToIso(cursor, -1)
  let streak = 0
  while (days.has(cursor)) {
    streak += 1
    cursor = addDaysToIso(cursor, -1)
  }
  return streak
}

/** Longest run of consecutive days with >=1 focus session, anywhere in history. */
export function bestStreak(sessions: FocusSession[]): number {
  const days = [...groupSessionsByDay(sessions).keys()].sort()
  if (days.length === 0) return 0
  let best = 1
  let run = 1
  for (let i = 1; i < days.length; i++) {
    run = addDaysToIso(days[i - 1], 1) === days[i] ? run + 1 : 1
    best = Math.max(best, run)
  }
  return best
}

export const STREAK_MILESTONES = [3, 7, 14, 30, 60, 100] as const

export interface StreakBadge {
  threshold: number
  label: string
  unlocked: boolean
}

/** Milestone badges unlocked by the best streak ever reached, e.g. "3+ day streak", "100+ day streak". */
export function streakBadges(sessions: FocusSession[]): StreakBadge[] {
  const best = bestStreak(sessions)
  return STREAK_MILESTONES.map((threshold) => ({
    threshold,
    label: `${threshold}-day streak`,
    unlocked: best >= threshold
  }))
}

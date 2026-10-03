import type { CalendarEvent, FocusSession, Project, Task } from '@ekagram/contract'
import { addDaysToIso, todayIso, toIsoDate } from './date'

// Focus and task statistics. Results carry stable keys (not display labels) so each client can
// format them in its own locale: day buckets are "YYYY-MM-DD", week buckets are keyed by their
// first day ("YYYY-MM-DD"), month buckets are "YYYY-MM".

export type StatsGranularity = 'day' | 'week' | 'month'

export const BUCKET_COUNTS: Record<StatsGranularity, number> = { day: 7, week: 8, month: 6 }

export interface StatsOptions {
  /** How many buckets to return, oldest first, ending with the one containing `now`. */
  count?: number
  now?: Date
}

export interface BucketTotal {
  key: string
  totalSeconds: number
}

export interface CompletionBucket {
  key: string
  completed: number
  total: number
}

export interface PomodoroTotal {
  id: string
  name: string
  completed: number
  estimated: number
}

export interface ProjectPomodoroTotal extends Omit<PomodoroTotal, 'name'> {
  /** null for the synthetic "no project" group - clients supply their own localized label. */
  name: string | null
}

/** Group id used for tasks without a project in `pomodoroTotalsByProject`. */
export const NO_PROJECT_ID = 'none'

/** Day-key (YYYY-MM-DD) -> total focus seconds logged that day. */
export function groupSessionsByDay(sessions: FocusSession[]): Map<string, number> {
  const totals = new Map<string, number>()
  for (const session of sessions) {
    const key = toIsoDate(new Date(session.startedAt))
    totals.set(key, (totals.get(key) ?? 0) + session.durationSeconds)
  }
  return totals
}

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

function lastNDayKeys(count: number, now: Date): string[] {
  const keys: string[] = []
  for (let i = count - 1; i >= 0; i--) keys.push(addDaysToIso(todayIso(now), -i))
  return keys
}

/** Rolling 7-day windows ending today, keyed by each window's first day. */
function lastNWeekRanges(count: number, now: Date): { startIso: string; endIso: string }[] {
  const ranges: { startIso: string; endIso: string }[] = []
  for (let i = count - 1; i >= 0; i--) {
    const endIso = addDaysToIso(todayIso(now), -7 * i)
    ranges.push({ startIso: addDaysToIso(endIso, -6), endIso })
  }
  return ranges
}

function lastNMonthKeys(count: number, now: Date): string[] {
  const keys: string[] = []
  for (let i = count - 1; i >= 0; i--) keys.push(monthKey(new Date(now.getFullYear(), now.getMonth() - i, 1)))
  return keys
}

/** Focus time totals for the last `count` buckets at the given granularity, ending now. */
export function bucketTotals(
  sessions: FocusSession[],
  granularity: StatsGranularity,
  { count = BUCKET_COUNTS[granularity], now = new Date() }: StatsOptions = {}
): BucketTotal[] {
  if (granularity === 'month') {
    const totals = new Map<string, number>()
    for (const s of sessions) {
      const key = monthKey(new Date(s.startedAt))
      totals.set(key, (totals.get(key) ?? 0) + s.durationSeconds)
    }
    return lastNMonthKeys(count, now).map((key) => ({ key, totalSeconds: totals.get(key) ?? 0 }))
  }

  const dayTotals = groupSessionsByDay(sessions)

  if (granularity === 'week') {
    return lastNWeekRanges(count, now).map(({ startIso, endIso }) => {
      let total = 0
      for (const [day, seconds] of dayTotals) {
        if (day >= startIso && day <= endIso) total += seconds
      }
      return { key: startIso, totalSeconds: total }
    })
  }

  return lastNDayKeys(count, now).map((key) => ({ key, totalSeconds: dayTotals.get(key) ?? 0 }))
}

/** Task completion rate (completed vs. total due) for the last `count` buckets, keyed by dueDate. */
export function taskCompletionRate(
  tasks: Pick<Task, 'dueDate' | 'completed'>[],
  granularity: StatsGranularity,
  { count = BUCKET_COUNTS[granularity], now = new Date() }: StatsOptions = {}
): CompletionBucket[] {
  const tally = (matches: (dueDate: string) => boolean) => {
    let completed = 0
    let total = 0
    for (const t of tasks) {
      if (!matches(t.dueDate)) continue
      total += 1
      if (t.completed) completed += 1
    }
    return { completed, total }
  }

  if (granularity === 'month') {
    return lastNMonthKeys(count, now).map((key) => ({ key, ...tally((d) => d.slice(0, 7) === key) }))
  }
  if (granularity === 'week') {
    return lastNWeekRanges(count, now).map(({ startIso, endIso }) => ({
      key: startIso,
      ...tally((d) => d >= startIso && d <= endIso)
    }))
  }
  return lastNDayKeys(count, now).map((key) => ({ key, ...tally((d) => d === key) }))
}

/** Top tasks by estimated pomodoros, completed vs. estimated. */
export function pomodoroTotalsByTask(tasks: Task[], limit = 10): PomodoroTotal[] {
  return [...tasks]
    .sort((a, b) => b.estimatedPomodoros - a.estimatedPomodoros)
    .slice(0, limit)
    .map((t) => ({ id: t.id, name: t.title, completed: t.completedPomodoros, estimated: t.estimatedPomodoros }))
}

/** Pomodoros completed vs. estimated, grouped by project. Tasks without a project - or whose
 *  project no longer exists - are grouped under NO_PROJECT_ID with a null name. */
export function pomodoroTotalsByProject(tasks: Task[], projects: Project[]): ProjectPomodoroTotal[] {
  const nameById = new Map(projects.map((p) => [p.id, p.name]))
  const totals = new Map<string, { completed: number; estimated: number }>()
  for (const t of tasks) {
    const key = t.projectId !== null && nameById.has(t.projectId) ? t.projectId : NO_PROJECT_ID
    const entry = totals.get(key) ?? { completed: 0, estimated: 0 }
    entry.completed += t.completedPomodoros
    entry.estimated += t.estimatedPomodoros
    totals.set(key, entry)
  }
  return [...totals.entries()]
    .map(([id, { completed, estimated }]) => ({
      id,
      name: id === NO_PROJECT_ID ? null : (nameById.get(id) ?? null),
      completed,
      estimated
    }))
    .sort((a, b) => b.estimated - a.estimated)
}

export interface EventFocusTotal {
  /** The event's id: the series' for a repeating event, so all its occurrences count together. */
  id: string
  /** Null when the event has since been deleted. */
  title: string | null
  totalSeconds: number
  sessions: number
}

/**
 * Focus time-blocked for calendar events (#145), most first. Sessions focused for any occurrence of a
 * repeating event (or a changed one) count towards the series. Sessions not started from an event are
 * left out; those whose event is gone are kept, untitled, so no focus time goes missing.
 */
export function focusTotalsByEvent(sessions: FocusSession[], events: CalendarEvent[]): EventFocusTotal[] {
  const byId = new Map(events.map((e) => [e.id, e]))
  const totals = new Map<string, EventFocusTotal>()
  for (const s of sessions) {
    if (!s.eventId) continue
    const event = byId.get(s.eventId)
    const rootId = event?.recurringEventId ?? s.eventId
    const root = byId.get(rootId) ?? event
    const entry = totals.get(rootId) ?? { id: rootId, title: root?.title ?? null, totalSeconds: 0, sessions: 0 }
    entry.totalSeconds += s.durationSeconds
    entry.sessions += 1
    totals.set(rootId, entry)
  }
  return [...totals.values()].sort((a, b) => b.totalSeconds - a.totalSeconds || a.id.localeCompare(b.id))
}

/** Consecutive days with >=1 focus session, ending today (or yesterday, so today-in-progress doesn't reset it). */
export function currentStreak(sessions: FocusSession[], now: Date = new Date()): number {
  const days = groupSessionsByDay(sessions)
  if (days.size === 0) return 0
  let cursor = todayIso(now)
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
  unlocked: boolean
}

/** Milestone badges unlocked by the best streak ever reached. */
export function streakBadges(sessions: FocusSession[]): StreakBadge[] {
  const best = bestStreak(sessions)
  return STREAK_MILESTONES.map((threshold) => ({ threshold, unlocked: best >= threshold }))
}

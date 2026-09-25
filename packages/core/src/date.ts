import type { Task } from '@ekagram/contract'

// Calendar-date helpers. Everything works on local wall-clock dates ("YYYY-MM-DD"), and every
// function that depends on "now" takes it as an optional last argument so callers (and the
// cross-platform fixtures) can pin the clock.

export type DateBucket = 'today' | 'tomorrow' | 'thisWeek' | 'planned'

export function toIsoDate(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function addDaysToIso(dateIso: string, days: number): string {
  const d = new Date(`${dateIso}T00:00:00`)
  d.setDate(d.getDate() + days)
  return toIsoDate(d)
}

/** Adds calendar months, clamping to the target month's last day instead of overflowing into the
 *  month after (JS's native Date.setMonth would turn Jan 31 + 1 month into Mar 3, not Feb 28). */
export function addMonthsToIso(dateIso: string, months: number): string {
  const d = new Date(`${dateIso}T00:00:00`)
  const day = d.getDate()
  const targetMonthIndex = d.getMonth() + months
  const target = new Date(d.getFullYear(), targetMonthIndex, 1)
  const daysInTargetMonth = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate()
  target.setDate(Math.min(day, daysInTargetMonth))
  return toIsoDate(target)
}

export function todayIso(now: Date = new Date()): string {
  return toIsoDate(now)
}

export function tomorrowIso(now: Date = new Date()): string {
  return addDaysToIso(todayIso(now), 1)
}

/** A date that always buckets as "this week" — used as the quick-add default while on that view. */
export function thisWeekDefaultIso(now: Date = new Date()): string {
  return addDaysToIso(todayIso(now), 3)
}

/** A date that always buckets as "planned" — used as the quick-add default while on that view. */
export function plannedDefaultIso(now: Date = new Date()): string {
  return addDaysToIso(todayIso(now), 8)
}

export function isToday(isoDateTime: string, now: Date = new Date()): boolean {
  return toIsoDate(new Date(isoDateTime)) === todayIso(now)
}

export function isOverdue(task: Pick<Task, 'completed' | 'dueDate'>, now: Date = new Date()): boolean {
  return !task.completed && task.dueDate < todayIso(now)
}

/** Buckets a due date relative to "now" — overdue tasks fall into Today so nothing gets lost. */
export function bucketForDueDate(dueDate: string, now: Date = new Date()): DateBucket {
  const today = todayIso(now)
  if (dueDate <= today) return 'today'
  if (dueDate === addDaysToIso(today, 1)) return 'tomorrow'
  if (dueDate <= addDaysToIso(today, 7)) return 'thisWeek'
  return 'planned'
}

/** Priority first, then manual order, then due date. */
export function sortTasks<T extends Pick<Task, 'priority' | 'order' | 'dueDate'>>(tasks: T[]): T[] {
  return [...tasks].sort(
    (a, b) => Number(b.priority) - Number(a.priority) || a.order - b.order || a.dueDate.localeCompare(b.dueDate)
  )
}

/** Buckets incomplete tasks into the four date-based views (Today/Tomorrow/This Week/Planned). */
export function groupTasksByDate<T extends Pick<Task, 'priority' | 'order' | 'dueDate'>>(
  tasks: T[],
  now: Date = new Date()
): Record<DateBucket, T[]> {
  const groups: Record<DateBucket, T[]> = { today: [], tomorrow: [], thisWeek: [], planned: [] }
  for (const task of tasks) {
    groups[bucketForDueDate(task.dueDate, now)].push(task)
  }
  for (const key of Object.keys(groups) as DateBucket[]) {
    groups[key] = sortTasks(groups[key])
  }
  return groups
}

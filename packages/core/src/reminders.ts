import type { CalendarEvent } from '@ekagram/contract'
import { expandEvents, type Occurrence } from './event-occurrences'

// Event reminders (#144): when each one is due, worked out the same way on the desktop, in the browser
// and on the server (for reminder emails), so they agree.

const MINUTE = 60_000

export interface DueReminder {
  /** Names this reminder for one occurrence at its current time: moving the event makes a new one,
   *  so a reminder fires again for the new time and never twice for the same. */
  key: string
  /** When it's due (ms). */
  at: number
  /** Minutes before the start. */
  minutes: number
  occurrence: Occurrence
}

/**
 * The reminders due in [from, to), in order. All-day events are reminded of in their own zone (their
 * day begins at midnight there). Pass all live events (series, one-off events and overrides). An
 * event that can't be expanded (bad data from elsewhere) is skipped, and reported to `onError`, so it
 * can't stop the others' reminders.
 */
export function dueReminders(
  events: CalendarEvent[],
  from: number,
  to: number,
  onError?: (err: unknown) => void
): DueReminder[] {
  if (to <= from) return []
  // Each series with its overrides, expanded in its own zone.
  const groups = new Map<string, CalendarEvent[]>()
  for (const e of events) {
    const root = e.recurringEventId ?? e.id
    const list = groups.get(root) ?? []
    list.push(e)
    groups.set(root, list)
  }
  const due: DueReminder[] = []
  for (const group of groups.values()) {
    const root = group.find((e) => e.recurringEventId === null)
    // Only as far ahead as this group's longest reminder: a reminder due in the window is for an
    // occurrence starting at most that long after it.
    const lead = Math.max(0, ...group.flatMap((e) => e.reminders))
    if (!root || !group.some((e) => e.reminders.length > 0)) continue
    let occurrences: Occurrence[]
    try {
      occurrences = expandEvents(group, { from, to: to + lead * MINUTE + 1, viewZone: root.timeZone })
    } catch (err) {
      onError?.(err)
      continue
    }
    for (const occurrence of occurrences) {
      for (const minutes of occurrence.event.reminders) {
        const at = occurrence.startMs - minutes * MINUTE
        if (at < from || at >= to) continue
        const key = `${occurrence.event.id}|${occurrence.occurrenceKey ?? ''}|${occurrence.startMs}|${minutes}`
        due.push({ key, at, minutes, occurrence })
      }
    }
  }
  return due.sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1))
}

/** How far back a check may look when it starts (the app was closed, or the machine asleep): a little
 *  late is still useful, an hour-old reminder isn't. */
export const REMINDER_CATCH_UP_MS = 10 * MINUTE
/** How often the apps check for due reminders: they arrive within a minute of their time. */
export const REMINDER_CHECK_MS = 20_000

/**
 * Checks for due reminders as time passes: each call returns those due since the last one (from at
 * most REMINDER_CATCH_UP_MS back), and remembers the window so none fires twice. `since` is where the
 * last check (perhaps in a previous run) left off.
 */
export function createReminderClock(since: number | null, now: number) {
  // A saved point in the future (the clock was wrong when it was saved) counts as now: otherwise
  // reminders would stay silent until real time caught up with it.
  let checkedTo = Math.max(Math.min(since ?? now, now), now - REMINDER_CATCH_UP_MS)
  return {
    /** The reminders due since the last check, given the events as they are now. The window is used
     *  up only once its reminders are worked out (a failure leaves it for the next check). */
    check(events: CalendarEvent[], at: number, onError?: (err: unknown) => void): DueReminder[] {
      const from = Math.max(checkedTo, at - REMINDER_CATCH_UP_MS)
      const due = dueReminders(events, from, at, onError)
      checkedTo = Math.max(checkedTo, at)
      return due
    },
    /** Where checking has got to (to remember across runs). */
    get checkedTo() {
      return checkedTo
    }
  }
}

/** A reminder's lead in the largest unit that says it exactly (90 minutes stays 90 minutes, not
 *  "1.5 hours"); every app words it from this. */
export function reminderLeadUnit(minutes: number): { unit: 'now' | 'minutes' | 'hours' | 'days'; count: number } {
  if (minutes === 0) return { unit: 'now', count: 0 }
  if (minutes % 1440 === 0) return { unit: 'days', count: minutes / 1440 }
  if (minutes % 60 === 0) return { unit: 'hours', count: minutes / 60 }
  return { unit: 'minutes', count: minutes }
}

/** The words for "in 10 minutes" / "starting now", in English (emails, the desktop's notifications). */
export function reminderLead(minutes: number): string {
  const { unit, count } = reminderLeadUnit(minutes)
  if (unit === 'now') return 'Starting now'
  const word = { minutes: 'minute', hours: 'hour', days: 'day' }[unit]
  return `In ${count} ${word}${count === 1 ? '' : 's'}`
}

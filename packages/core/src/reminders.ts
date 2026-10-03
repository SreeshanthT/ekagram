import type { CalendarEvent } from '@ekagram/contract'
import { expandEvents, type Occurrence } from './event-occurrences'

// Event reminders (#144): when each one is due, worked out the same way on the desktop, in the browser
// and on the server (for reminder emails), so they agree.

const MINUTE = 60_000
/** The furthest ahead a reminder can be (the contract's limit: four weeks). */
const MAX_LEAD_MS = 40_320 * MINUTE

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
 * day begins at midnight there). Pass all live events (series, one-off events and overrides).
 */
export function dueReminders(events: CalendarEvent[], from: number, to: number): DueReminder[] {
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
    if (!root || !group.some((e) => e.reminders.length > 0)) continue
    // A reminder due in the window is for an occurrence starting up to four weeks after it.
    const occurrences = expandEvents(group, { from, to: to + MAX_LEAD_MS, viewZone: root.timeZone })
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
  let checkedTo = Math.max(since ?? now, now - REMINDER_CATCH_UP_MS)
  return {
    /** The reminders due since the last check, given the events as they are now. */
    check(events: CalendarEvent[], at: number): DueReminder[] {
      const from = Math.max(checkedTo, at - REMINDER_CATCH_UP_MS)
      checkedTo = Math.max(checkedTo, at)
      return dueReminders(events, from, at)
    },
    /** Where checking has got to (to remember across runs). */
    get checkedTo() {
      return checkedTo
    }
  }
}

/** The words for "in 10 minutes" / "now", in English (emails and the desktop's notifications). */
export function reminderLead(minutes: number): string {
  if (minutes === 0) return 'Starting now'
  if (minutes < 60) return `In ${minutes} minute${minutes === 1 ? '' : 's'}`
  if (minutes < 1440) return `In ${minutes / 60} hour${minutes === 60 ? '' : 's'}`
  return `In ${minutes / 1440} day${minutes === 1440 ? '' : 's'}`
}

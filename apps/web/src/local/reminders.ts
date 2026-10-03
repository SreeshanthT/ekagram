import type { CalendarEvent } from '@ekagram/contract'
import { REMINDER_CHECK_MS, createReminderClock, type DueReminder } from '@ekagram/core'
import { i18n } from '@ekagram/ui/i18n'

// Event reminders in the browser (#144): while a tab is open, one tab (a Web Lock picks it) checks for
// due reminders and shows them as notifications. Where checking got to is kept per database, so a
// reload neither repeats one nor misses one from the last few minutes. With every tab closed, reminder
// emails (from the server, opt-in) are the fallback.

function show(reminder: DueReminder) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  const { occurrence, minutes } = reminder
  const time = occurrence.allDay
    ? i18n.t('calendar.allDay')
    : new Intl.DateTimeFormat(i18n.language, { hour: 'numeric', minute: '2-digit' }).format(
        new Date(occurrence.startMs)
      )
  const lead =
    minutes === 0
      ? i18n.t('calendar.reminderNotice.now')
      : minutes < 60
        ? i18n.t('calendar.reminderNotice.minutes', { count: minutes })
        : minutes < 1440
          ? i18n.t('calendar.reminderNotice.hours', { count: minutes / 60 })
          : i18n.t('calendar.reminderNotice.days', { count: minutes / 1440 })
  try {
    new Notification(occurrence.event.title, {
      body: `${lead} · ${time}`,
      icon: '/favicon.png',
      tag: `ekagram-reminder-${reminder.key}`
    })
  } catch (err) {
    console.error('Could not show a reminder', err)
  }
}

const readCheckedTo = (key: string): number | null => {
  try {
    const value = Number(localStorage.getItem(key))
    return Number.isFinite(value) && value > 0 ? value : null
  } catch {
    return null
  }
}
const writeCheckedTo = (key: string, value: number) => {
  try {
    localStorage.setItem(key, String(value))
  } catch {
    // Not kept: a reload may then miss a reminder from the last few minutes.
  }
}

/**
 * Checks for due reminders while this tab holds the lock (other tabs wait their turn). `name` keeps
 * each database's progress apart. Returns a stop function.
 */
export function startReminders(getEvents: () => Promise<CalendarEvent[]>, name: string): () => void {
  const storageKey = `ekagram.reminders.${name}`
  const stop = new AbortController()
  const run = async () => {
    const clock = createReminderClock(readCheckedTo(storageKey), Date.now())
    while (!stop.signal.aborted) {
      try {
        for (const reminder of clock.check(await getEvents(), Date.now())) show(reminder)
        writeCheckedTo(storageKey, clock.checkedTo)
      } catch (err) {
        console.error('Reminder check failed', err)
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, REMINDER_CHECK_MS)
        stop.signal.addEventListener('abort', () => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
  }
  if (typeof navigator !== 'undefined' && navigator.locks) {
    // One lock per database: a page keeps its local-mode platform alive while signed in, and its
    // (then empty) reminders mustn't hold up the account's.
    navigator.locks.request(`ekagram-reminders-${name}`, { signal: stop.signal }, run).catch((err: unknown) => {
      if ((err as Error)?.name !== 'AbortError') console.error('Reminders could not start', err)
    })
  } else {
    void run()
  }
  return () => stop.abort()
}

/** Asks for permission to notify (only from a click, as browsers require). */
export function askForReminderNotifications(): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'default') return
  void Notification.requestPermission().catch(() => {})
}

import { Notification } from 'electron'
import { REMINDER_CHECK_MS, createReminderClock, reminderLead, type DueReminder } from '@ekagram/core'
import { getEvents, getKvValue, setKvValue } from './db'
import { log } from './logger'
import { showMainWindow } from './windowManager'
import icon from '../../resources/icon.png?asset'

// Event reminders on the desktop (#144): checked in the main process, so they come with the window
// minimized or behind other apps, as OS notifications. Where checking got to is kept (in kv), so a
// restart neither repeats one nor misses one from the last few minutes.

const CHECKED_KEY = 'reminders.checkedTo'

let timer: ReturnType<typeof setInterval> | null = null
/** Notifications on screen: held here, or one could be collected (and its click lost) while shown. */
const showing = new Set<Notification>()

function notify(reminder: DueReminder): void {
  if (!Notification.isSupported()) return
  const { occurrence } = reminder
  const time = occurrence.allDay
    ? 'All day'
    : new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(occurrence.startMs))
  const notification = new Notification({
    title: occurrence.event.title,
    body: `${reminderLead(reminder.minutes)} · ${time}`,
    icon
  })
  showing.add(notification)
  notification.on('click', () => {
    showing.delete(notification)
    showMainWindow()
  })
  notification.on('close', () => showing.delete(notification))
  notification.show()
}

/** Starts checking for due reminders (every REMINDER_CHECK_MS: each arrives within a minute). */
export function startReminders(now = Date.now()): void {
  if (timer) return
  const saved = Number(getKvValue(CHECKED_KEY))
  const clock = createReminderClock(Number.isFinite(saved) && saved > 0 ? saved : null, now)
  const check = () => {
    try {
      for (const reminder of clock.check(getEvents(), Date.now(), (err) =>
        log.error('A reminder could not be worked out', err)
      )) {
        notify(reminder)
      }
      setKvValue(CHECKED_KEY, String(clock.checkedTo))
    } catch (err) {
      log.error('Reminder check failed', err)
    }
  }
  check()
  timer = setInterval(check, REMINDER_CHECK_MS)
}

export function stopReminders(): void {
  if (timer) clearInterval(timer)
  timer = null
}

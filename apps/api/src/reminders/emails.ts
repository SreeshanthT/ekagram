import { REMINDER_CATCH_UP_MS, dueReminders, reminderLead, type DueReminder } from '@ekagram/core'
import { and, eq, isNull, lt, sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { eventFromRow } from '../db/mappers'
import { events, reminderDeliveries, users, userSettings } from '../db/schema'
import type { Mailer } from '../mail/mailer'

// Reminder emails (#144): for people who turned them on, every event reminder also comes by email,
// from here, so it arrives when no app is open. Every API instance runs the check; a lock lets one
// at a time do it, and each reminder is recorded before it's sent, so none goes out twice.

/** How long sent reminders are remembered (well past the catch-up window). */
const DELIVERY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** When an occurrence is, in the event's own zone (the server doesn't know the reader's). */
function when(reminder: DueReminder): string {
  const { occurrence } = reminder
  const zone = occurrence.event.timeZone
  if (occurrence.allDay) {
    return new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeZone: 'UTC' }).format(
      new Date(`${occurrence.startDate}T12:00:00Z`)
    )
  }
  const at = new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeStyle: 'short', timeZone: zone }).format(
    new Date(occurrence.startMs)
  )
  return `${at} (${zone.replace(/_/g, ' ')})`
}

export function reminderEmail(to: string, reminder: DueReminder, appUrl: string | null) {
  const title = reminder.occurrence.event.title
  const lead = reminderLead(reminder.minutes)
  const subject = `${lead}: ${title}`
  const line = `${title} — ${when(reminder)}`
  const outro = 'You get these because event reminders by email are on in Ekagram’s settings.'
  return {
    to,
    subject,
    text: `${lead}\n\n${line}\n\n${appUrl ? `Open Ekagram: ${appUrl}\n\n` : ''}${outro}\n`,
    html:
      `<p>${escapeHtml(lead)}</p><p><strong>${escapeHtml(title)}</strong> — ${escapeHtml(when(reminder))}</p>` +
      (appUrl ? `<p><a href="${escapeHtml(appUrl)}">Open Ekagram</a></p>` : '') +
      `<p>${escapeHtml(outro)}</p>`
  }
}

/**
 * Sends the reminder emails due now (since REMINDER_CATCH_UP_MS ago) to everyone who turned them on.
 * Returns how many were sent, or null if another instance is already doing this.
 */
export async function sendReminderEmails(
  db: Db,
  mailer: Mailer,
  {
    now = Date.now(),
    appUrl = null,
    onError
  }: { now?: number; appUrl?: string | null; onError?: (err: unknown) => void } = {}
): Promise<number | null> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ locked: boolean }>(
      sql`SELECT pg_try_advisory_xact_lock(hashtextextended('ekagram.reminders', 0)) AS locked`
    )
    if (rows[0]?.locked !== true) return null

    await tx.delete(reminderDeliveries).where(lt(reminderDeliveries.sentAt, new Date(now - DELIVERY_RETENTION_MS)))
    const recipients = await tx
      .select({ id: users.id, email: users.email })
      .from(userSettings)
      .innerJoin(users, eq(users.id, userSettings.userId))
      .where(and(eq(userSettings.key, 'reminderEmails'), sql`${userSettings.value} = 'true'::jsonb`))

    let sent = 0
    for (const user of recipients) {
      const rows = await tx
        .select()
        .from(events)
        .where(and(eq(events.userId, user.id), isNull(events.deletedAt)))
      const due = dueReminders(rows.map(eventFromRow), now - REMINDER_CATCH_UP_MS, now)
      for (const reminder of due) {
        // Recorded first: a reminder recorded (by this run or an earlier one) is never sent again.
        const [claimed] = await tx
          .insert(reminderDeliveries)
          .values({ userId: user.id, key: reminder.key, sentAt: new Date(now) })
          .onConflictDoNothing()
          .returning({ key: reminderDeliveries.key })
        if (!claimed) continue
        try {
          await mailer.send(reminderEmail(user.email, reminder, appUrl))
          sent++
        } catch (err) {
          // Not sent: forget just this one, so the next run tries it again (while it's still within
          // catch-up). Not thrown: that would undo the records of the ones already sent.
          await tx
            .delete(reminderDeliveries)
            .where(and(eq(reminderDeliveries.userId, user.id), eq(reminderDeliveries.key, reminder.key)))
          onError?.(err)
        }
      }
    }
    return sent
  })
}

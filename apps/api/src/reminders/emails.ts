import { REMINDER_CATCH_UP_MS, dueReminders, reminderLead, type DueReminder } from '@ekagram/core'
import { and, eq, isNull, lt, sql } from 'drizzle-orm'
import type { CalendarEvent } from '@ekagram/contract'
import type { Db } from '../db/client'
import { eventFromRow } from '../db/mappers'
import { events, reminderDeliveries, users, userSettings } from '../db/schema'
import { escapeHtml, type Mailer } from '../mail/mailer'

// Reminder emails (#144): for people who turned them on, every event reminder also comes by email,
// from here, so it arrives when no app is open. Every API instance may run this: each email is claimed
// (a committed row, unique per account and reminder) before it's sent, so none goes out twice, and a
// failure (a send, or one account's data) touches only that one.

/** How long sent reminders are remembered (well past the catch-up window). */
const DELIVERY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/** When an occurrence is, in the event's own zone (the server doesn't know the reader's). */
function when(reminder: DueReminder): string {
  const { occurrence } = reminder
  if (occurrence.allDay) {
    return new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeZone: 'UTC' }).format(
      new Date(`${occurrence.startDate}T12:00:00Z`)
    )
  }
  const zone = occurrence.event.timeZone
  const at = new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeStyle: 'short', timeZone: zone }).format(
    new Date(occurrence.startMs)
  )
  return `${at} (${zone.replace(/_/g, ' ')})`
}

export function reminderEmail(to: string, reminder: DueReminder, appUrl: string | null) {
  const title = reminder.occurrence.event.title
  const lead = reminderLead(reminder.minutes)
  const outro = 'You get these because event reminders by email are on in Ekagram’s settings.'
  return {
    to,
    subject: `${lead}: ${title}`,
    text: `${lead}\n\n${title} — ${when(reminder)}\n\n${appUrl ? `Open Ekagram: ${appUrl}\n\n` : ''}${outro}\n`,
    html:
      `<p>${escapeHtml(lead)}</p><p><strong>${escapeHtml(title)}</strong> — ${escapeHtml(when(reminder))}</p>` +
      (appUrl ? `<p><a href="${escapeHtml(appUrl)}">Open Ekagram</a></p>` : '') +
      `<p>${escapeHtml(outro)}</p>`
  }
}

/**
 * Sends the reminder emails due now (since REMINDER_CATCH_UP_MS ago) to everyone who turned them on
 * (and isn't banned or leaving). Returns how many were sent.
 */
export async function sendReminderEmails(
  db: Db,
  mailer: Mailer,
  {
    now = Date.now(),
    appUrl = null,
    onError
  }: { now?: number; appUrl?: string | null; onError?: (err: unknown) => void } = {}
): Promise<number> {
  await db.delete(reminderDeliveries).where(lt(reminderDeliveries.sentAt, new Date(now - DELIVERY_RETENTION_MS)))

  // Every live event of everyone who wants reminder emails, in one query.
  const rows = await db
    .select({ userId: users.id, email: users.email, event: events })
    .from(userSettings)
    .innerJoin(users, eq(users.id, userSettings.userId))
    .innerJoin(events, and(eq(events.userId, users.id), isNull(events.deletedAt)))
    .where(
      and(
        eq(userSettings.key, 'reminderEmails'),
        sql`${userSettings.value} = 'true'::jsonb`,
        eq(users.banned, false),
        isNull(users.deletionRequestedAt)
      )
    )
  const byUser = new Map<string, { email: string; events: CalendarEvent[] }>()
  for (const row of rows) {
    const entry = byUser.get(row.userId) ?? { email: row.email, events: [] }
    entry.events.push(eventFromRow(row.event))
    byUser.set(row.userId, entry)
  }

  let sent = 0
  for (const [userId, { email, events: own }] of byUser) {
    try {
      for (const reminder of dueReminders(own, now - REMINDER_CATCH_UP_MS, now, onError)) {
        // Claimed first (committed): a reminder claimed by this run, an earlier one or another
        // instance is never sent again.
        const [claimed] = await db
          .insert(reminderDeliveries)
          .values({ userId, key: reminder.key, sentAt: new Date(now) })
          .onConflictDoNothing()
          .returning({ key: reminderDeliveries.key })
        if (!claimed) continue
        try {
          await mailer.send(reminderEmail(email, reminder, appUrl))
          sent++
        } catch (err) {
          // Not sent: unclaim it, so the next run tries it again (while it's still within catch-up).
          await db
            .delete(reminderDeliveries)
            .where(and(eq(reminderDeliveries.userId, userId), eq(reminderDeliveries.key, reminder.key)))
          onError?.(err)
        }
      }
    } catch (err) {
      // This account's reminders failed (its data, the database): the others still go.
      onError?.(err)
    }
  }
  return sent
}

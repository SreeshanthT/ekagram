import closeWithGrace from 'close-with-grace'
import { buildApp } from './app'
import { ConfigError, loadConfig } from './config'
import { createAuth } from './auth/auth'
import { createDatabase, databaseReadinessCheck } from './db/client'
import { createSyncHub, createSyncListener } from './sync/live'
import { createSmtpMailer } from './mail/mailer'
import { purgeExpiredSyncData } from './sync/retention'
import { purgeDeletedAccounts } from './account/deletion'
import { sendReminderEmails } from './reminders/emails'
import { REMINDER_CHECK_MS } from '@ekagram/core'
import { runCalendarSync } from './calendar/sync'

/** How often expired sync data and accounts past their deletion grace period are purged. */
const RETENTION_INTERVAL_MS = 6 * 60 * 60 * 1000

async function main() {
  const config = loadConfig()
  // The pool connects lazily (first query), so logging its idle-connection errors can be wired up
  // once the app - and its logger - exists.
  const database = createDatabase(config.databaseUrl)
  const mailer = createSmtpMailer(config.smtpUrl, config.mailFrom)
  const auth = createAuth({
    config,
    db: database.db,
    mailer,
    onMailError: (err, subject) => app.log.error({ err, subject }, 'Failed to send email')
  })
  // Real-time sync (#245): one listening connection per instance feeds every open stream.
  const hub = config.syncLive ? createSyncHub() : null
  const app = await buildApp({
    config,
    auth,
    db: database.db,
    readinessChecks: [databaseReadinessCheck(database.pool)],
    ...(hub ? { live: { hub } } : {})
  })
  const listener = hub ? createSyncListener({ databaseUrl: config.databaseUrl, hub, log: app.log }) : null
  await listener?.start()
  database.pool.on('error', (err) => app.log.error({ err }, 'Idle database connection failed'))

  // Sync retention (ADR 0004), then erasing accounts past their deletion grace period (#122): one
  // after the other, and under one lock across instances (src/maintenance.ts).
  const purge = async () => {
    try {
      const result = await purgeExpiredSyncData(database.db)
      if (result) app.log.info(result, 'Purged expired sync data')
    } catch (err) {
      app.log.error({ err }, 'Sync retention failed')
    }
    try {
      const count = await purgeDeletedAccounts(database.db)
      if (count) app.log.info({ count }, 'Erased accounts scheduled for deletion')
    } catch (err) {
      app.log.error({ err }, 'Account deletion failed')
    }
  }
  // Reminder emails (#144), for people who turned them on: checked often enough to arrive within a
  // minute. Every instance may run it: each email is claimed before it's sent (src/reminders/emails.ts).
  const remind = async () => {
    try {
      const sent = await sendReminderEmails(database.db, mailer, {
        appUrl: config.appUrl,
        onError: (err) => app.log.error({ err }, 'Failed to send a reminder email')
      })
      if (sent) app.log.info({ sent }, 'Sent reminder emails')
    } catch (err) {
      app.log.error({ err }, 'Reminder emails failed')
    }
  }
  const reminderTimer = setInterval(remind, REMINDER_CHECK_MS).unref()
  // Google Calendar sync (#146): every account that's due (src/calendar/sync.ts). Every instance may
  // run it: an account is claimed before it's synced. One round at a time per instance.
  let syncing = false
  const syncCalendars = async () => {
    if (syncing) return
    syncing = true
    try {
      await runCalendarSync(database.db, config, {
        onError: (err, userId) => app.log.error({ err, userId }, 'Google Calendar sync failed')
      })
    } catch (err) {
      app.log.error({ err }, 'Google Calendar sync failed')
    } finally {
      syncing = false
    }
  }
  const calendarTimer = setInterval(syncCalendars, 30_000).unref()
  const firstPurge = setTimeout(purge, 60_000).unref()
  const purgeTimer = setInterval(purge, RETENTION_INTERVAL_MS).unref()

  // On SIGTERM/SIGINT (deploys, Ctrl+C) stop accepting connections and let in-flight requests finish,
  // giving up after 10s; an uncaught error takes the same path after being logged.
  closeWithGrace({ delay: 10_000 }, async ({ err, signal }) => {
    if (err) app.log.error({ err }, 'Shutting down after an unhandled error')
    else app.log.info({ signal }, 'Shutting down')
    clearTimeout(firstPurge)
    clearInterval(purgeTimer)
    clearInterval(reminderTimer)
    clearInterval(calendarTimer)
    await app.close()
    await listener?.close()
    await database.close()
  })

  await app.listen({ host: config.host, port: config.port })
}

main().catch((err) => {
  // Configuration problems are listed plainly; anything else is a crash before logging was set up.
  console.error(err instanceof ConfigError ? err.message : err)
  process.exit(1)
})

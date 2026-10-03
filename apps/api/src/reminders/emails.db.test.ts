import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMemoryMailer, type Mailer } from '../mail/mailer'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { createEvent, createSignedInUser, setSettings } from '../test/factories'
import { eq } from 'drizzle-orm'
import { users } from '../db/schema'
import { sendReminderEmails } from './emails'

let t: TestDatabase

beforeAll(async () => {
  t = await createTestDatabase()
})

afterAll(async () => {
  await t?.destroy()
})

const utc = (s: string) => Date.parse(s)

describe('reminder emails', () => {
  it('go to people who turned them on, when each reminder is due, once', async () => {
    const on = await createSignedInUser(t.db)
    const off = await createSignedInUser(t.db)
    await setSettings(t.db, on.id, { reminderEmails: true })
    // 09:00 in London is 08:00 UTC; a 10-minute reminder is due at 07:50.
    const standup = { start: '2026-10-05T09:00', end: '2026-10-05T09:15', timeZone: 'Europe/London', reminders: [10] }
    await createEvent(t.db, on.id, { ...standup, title: 'Standup' })
    await createEvent(t.db, off.id, { ...standup, title: 'Not emailed' })

    const mailer = createMemoryMailer()
    expect(await sendReminderEmails(t.db, mailer, { now: utc('2026-10-05T07:49:00Z') })).toBe(0)
    expect(
      await sendReminderEmails(t.db, mailer, { now: utc('2026-10-05T07:50:20Z'), appUrl: 'https://app.example' })
    ).toBe(1)
    expect(mailer.messages).toHaveLength(1)
    const [message] = mailer.messages
    expect(message.to).toContain(on.id) // the test account's address is made from its id
    expect(message.subject).toBe('In 10 minutes: Standup')
    // ICU versions differ on the comma after the weekday.
    expect(message.text).toMatch(/Standup — Monday,? 5 October 2026 at 09:00 \(Europe\/London\)/)
    expect(message.text).toContain('Open Ekagram: https://app.example')
    // A later check (still within catch-up) doesn't send it again.
    expect(await sendReminderEmails(t.db, mailer, { now: utc('2026-10-05T07:55:00Z') })).toBe(0)
    expect(mailer.messages).toHaveLength(1)
  })

  it('try a failed one again next time, without resending the others', async () => {
    const user = await createSignedInUser(t.db)
    await setSettings(t.db, user.id, { reminderEmails: true })
    await createEvent(t.db, user.id, {
      title: 'A',
      start: '2026-11-02T10:00',
      end: '2026-11-02T10:30',
      timeZone: 'UTC',
      reminders: [0]
    })
    await createEvent(t.db, user.id, {
      title: 'B',
      start: '2026-11-02T10:00',
      end: '2026-11-02T10:30',
      timeZone: 'UTC',
      reminders: [0]
    })
    const sent: string[] = []
    let failB = true
    const flaky: Mailer = {
      async send(m) {
        if (m.subject.endsWith(': B') && failB) throw new Error('SMTP down')
        sent.push(m.subject)
      }
    }
    const errors: unknown[] = []
    expect(
      await sendReminderEmails(t.db, flaky, { now: utc('2026-11-02T10:00:10Z'), onError: (e) => errors.push(e) })
    ).toBe(1)
    expect(errors).toHaveLength(1)
    failB = false
    expect(await sendReminderEmails(t.db, flaky, { now: utc('2026-11-02T10:00:40Z') })).toBe(1)
    expect(sent).toEqual(['Starting now: A', 'Starting now: B'])
  })

  it('skip banned accounts and accounts on their way to deletion', async () => {
    const banned = await createSignedInUser(t.db)
    const leaving = await createSignedInUser(t.db)
    for (const user of [banned, leaving]) {
      await setSettings(t.db, user.id, { reminderEmails: true })
      await createEvent(t.db, user.id, {
        title: 'Hidden',
        start: '2026-11-20T10:00',
        end: '2026-11-20T10:30',
        timeZone: 'UTC',
        reminders: [0]
      })
    }
    await t.db.update(users).set({ banned: true }).where(eq(users.id, banned.id))
    await t.db.update(users).set({ deletionRequestedAt: new Date() }).where(eq(users.id, leaving.id))
    const mailer = createMemoryMailer()
    expect(await sendReminderEmails(t.db, mailer, { now: utc('2026-11-20T10:00:05Z') })).toBe(0)
  })

  it('send once even when two instances run at the same moment', async () => {
    const user = await createSignedInUser(t.db)
    await setSettings(t.db, user.id, { reminderEmails: true })
    await createEvent(t.db, user.id, {
      title: 'Once',
      start: '2026-12-01T10:00',
      end: '2026-12-01T10:30',
      timeZone: 'UTC',
      reminders: [0]
    })
    const mailer = createMemoryMailer()
    const at = { now: utc('2026-12-01T10:00:05Z') }
    const results = await Promise.all([sendReminderEmails(t.db, mailer, at), sendReminderEmails(t.db, mailer, at)])
    expect(mailer.messages.filter((m) => m.subject.endsWith('Once'))).toHaveLength(1)
    expect(results.reduce((a, b) => a + b, 0)).toBe(1)
  })
})

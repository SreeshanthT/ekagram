import { accountExportSchema, ACCOUNT_DELETION_GRACE_DAYS, type AccountExport } from '@ekagram/contract'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { App } from '../app'
import { users } from '../db/schema'
import { createTestApp } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import {
  createFocusSession,
  createProject,
  createEvent,
  createNote,
  createSavedFilter,
  createSession,
  createSignedInUser,
  createTask,
  setSettings
} from '../test/factories'
import { pushMutations } from '../sync/push'
import { RECORD_ENTITIES } from '../sync/registry'
import { purgeDeletedAccounts } from './deletion'

let t: TestDatabase
let app: App

beforeAll(async () => {
  t = await createTestDatabase()
  ;({ app } = await createTestApp(t))
})

afterAll(async () => {
  await app?.close()
  await t?.destroy()
})

const DAY = 24 * 60 * 60 * 1000
const call = (method: 'GET' | 'POST' | 'DELETE', url: string, headers: Record<string, string>) =>
  app.inject({ method, url, headers })

describe('GET /me', () => {
  it('describes the account, with no deletion scheduled', async () => {
    const user = await createSignedInUser(t.db)
    const res = await call('GET', '/me', user.headers)
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ id: user.id, role: 'user', deletionScheduledFor: null })
  })
})

describe('GET /me/export', () => {
  it('contains every entity type, live records only, and nothing of other accounts', async () => {
    const user = await createSignedInUser(t.db)
    const other = await createSignedInUser(t.db)
    const project = await createProject(t.db, user.id, { name: 'Thesis' })
    const task = await createTask(t.db, user.id, { title: 'Draft', projectId: project.id })
    await createTask(t.db, user.id, { title: 'Deleted' }).then((gone) =>
      pushMutations(t.db, user.id, [
        { mutationId: `del-${gone.id}`, op: 'delete', entity: 'task', id: gone.id, updatedAt: new Date().toISOString() }
      ])
    )
    const session = await createFocusSession(t.db, user.id, { taskId: task.id })
    const filter = await createSavedFilter(t.db, user.id, { tags: ['writing'] })
    const note = await createNote(t.db, user.id, { kind: 'sticky', color: '#ffd54f' })
    const event = await createEvent(t.db, user.id, { rrule: 'FREQ=WEEKLY;BYDAY=MO' })
    await setSettings(t.db, user.id, { workDurationMin: 50 })
    await createTask(t.db, other.id, { title: 'Not yours' })

    const res = await call('GET', '/me/export', user.headers)
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="ekagram-export-\d{4}-\d{2}-\d{2}\.json"$/
    )
    const data: AccountExport = accountExportSchema.parse(res.json())
    expect(data).toMatchObject({ format: 'ekagram-export', version: 1, account: { id: user.id } })
    expect(data.tasks).toEqual([task])
    expect(data.projects).toEqual([project])
    expect(data.focusSessions).toEqual([session])
    expect(data.savedFilters).toEqual([filter])
    expect(data.notes).toEqual([note])
    expect(data.events).toEqual([event])
    expect(data.settings.workDurationMin).toBe(50)
    // Every synced entity type is in the export (it's built from the sync registry), plus devices and
    // sign-ins, never with a session token.
    const exportKeys: Record<string, keyof AccountExport> = {
      task: 'tasks',
      project: 'projects',
      focusSession: 'focusSessions',
      savedFilter: 'savedFilters',
      note: 'notes',
      event: 'events'
    }
    for (const entity of Object.keys(RECORD_ENTITIES)) {
      expect(Array.isArray(data[exportKeys[entity]]), entity).toBe(true)
    }
    expect(data.signIns).toHaveLength(1)
    expect(data.devices).toEqual([])
    expect(data.aiConversations).toEqual([])
    expect(JSON.stringify(data)).not.toContain(user.token)
  })
})

describe('devices', () => {
  it('lists the sessions signed in, marks this one, and signs another out', async () => {
    const user = await createSignedInUser(t.db)
    const laptop = await createSession(t.db, user.id)

    const listed = (await call('GET', '/me/sessions', user.headers)).json() as { id: string; current: boolean }[]
    expect(listed).toHaveLength(2)
    expect(listed.filter((s) => s.current)).toHaveLength(1)
    expect(JSON.stringify(listed)).not.toContain(laptop.token)

    const other = listed.find((s) => !s.current)!
    expect((await call('DELETE', `/me/sessions/${other.id}`, user.headers)).statusCode).toBe(204)
    expect((await call('GET', '/me', laptop.headers)).statusCode).toBe(401)
    expect((await call('GET', '/me', user.headers)).statusCode).toBe(200)
  })

  it("can't sign out another account's device", async () => {
    const user = await createSignedInUser(t.db)
    const victim = await createSignedInUser(t.db)
    const [victimSession] = (await call('GET', '/me/sessions', victim.headers)).json() as { id: string }[]
    expect((await call('DELETE', `/me/sessions/${victimSession.id}`, user.headers)).statusCode).toBe(404)
    expect((await call('GET', '/me', victim.headers)).statusCode).toBe(200)
  })
})

describe('account deletion', () => {
  it('schedules deletion after the grace period, keeps the first date, and can be cancelled', async () => {
    const user = await createSignedInUser(t.db)
    const before = Date.now()
    const scheduled = (await call('POST', '/me/deletion', user.headers)).json() as { deletionScheduledFor: string }
    const due = Date.parse(scheduled.deletionScheduledFor)
    expect(due).toBeGreaterThanOrEqual(before + ACCOUNT_DELETION_GRACE_DAYS * DAY - 1000)
    expect(due).toBeLessThanOrEqual(Date.now() + ACCOUNT_DELETION_GRACE_DAYS * DAY)
    expect((await call('GET', '/me', user.headers)).json().deletionScheduledFor).toBe(scheduled.deletionScheduledFor)

    // Asking again can't push the date out.
    const again = (await call('POST', '/me/deletion', user.headers)).json()
    expect(again.deletionScheduledFor).toBe(scheduled.deletionScheduledFor)

    expect((await call('DELETE', '/me/deletion', user.headers)).statusCode).toBe(204)
    expect((await call('GET', '/me', user.headers)).json().deletionScheduledFor).toBeNull()
  })

  it('erases every row of an account once the grace period has passed, and only that account', async () => {
    const doomed = await createSignedInUser(t.db)
    const kept = await createSignedInUser(t.db)
    for (const user of [doomed, kept]) {
      const project = await createProject(t.db, user.id)
      const task = await createTask(t.db, user.id, { projectId: project.id })
      await createFocusSession(t.db, user.id, { taskId: task.id })
      await createSavedFilter(t.db, user.id)
      await setSettings(t.db, user.id, { workDurationMin: 40 })
      await pushMutations(t.db, user.id, [
        {
          mutationId: `m-${user.id}`,
          op: 'upsert',
          entity: 'project',
          data: { ...project, updatedAt: new Date().toISOString() }
        }
      ])
    }
    await call('POST', '/me/deletion', doomed.headers)
    await call('POST', '/me/deletion', kept.headers)
    // `kept` asked too, but later: still inside its grace period at the purge below.
    await t.db.update(users).set({ deletionRequestedAt: new Date() }).where(eq(users.id, kept.id))
    await t.db
      .update(users)
      .set({ deletionRequestedAt: new Date(Date.now() - (ACCOUNT_DELETION_GRACE_DAYS + 1) * DAY) })
      .where(eq(users.id, doomed.id))

    expect(await purgeDeletedAccounts(t.db)).toBe(1)

    // Every table with a user_id column, found from the database itself, so new tables are covered.
    const { rows: tables } = await t.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'user_id'"
    )
    expect(tables.length).toBeGreaterThanOrEqual(10)
    for (const { table_name } of tables) {
      const doomedRows = await t.pool.query(`SELECT 1 FROM "${table_name}" WHERE user_id = $1`, [doomed.id])
      expect(doomedRows.rowCount, table_name).toBe(0)
    }
    const userRow = await t.pool.query('SELECT 1 FROM users WHERE id = $1', [doomed.id])
    expect(userRow.rowCount).toBe(0)
    expect((await call('GET', '/me', doomed.headers)).statusCode).toBe(401)

    const keptTasks = await t.pool.query('SELECT 1 FROM tasks WHERE user_id = $1', [kept.id])
    expect(keptTasks.rowCount).toBe(1)
    expect((await call('GET', '/me', kept.headers)).statusCode).toBe(200)
  })

  it('skips the round while other maintenance holds the lock', async () => {
    const holder = await t.pool.connect()
    try {
      await holder.query('BEGIN')
      await holder.query("SELECT pg_advisory_xact_lock(hashtextextended('ekagram.maintenance', 0))")
      expect(await purgeDeletedAccounts(t.db)).toBeNull()
      await holder.query('COMMIT')
    } finally {
      holder.release()
    }
    expect(await purgeDeletedAccounts(t.db)).not.toBeNull()
  })

  it('also removes leftovers Better Auth keeps without a foreign key (pending password resets)', async () => {
    const user = await createSignedInUser(t.db)
    await t.pool.query(
      "INSERT INTO verifications (id, identifier, value, expires_at) VALUES ('v1', 'reset-password:abc', $1, now() + interval '1 hour')",
      [user.id]
    )
    await t.db
      .update(users)
      .set({ deletionRequestedAt: new Date(Date.now() - (ACCOUNT_DELETION_GRACE_DAYS + 1) * DAY) })
      .where(eq(users.id, user.id))
    await purgeDeletedAccounts(t.db)
    expect((await t.pool.query("SELECT 1 FROM verifications WHERE id = 'v1'")).rowCount).toBe(0)
  })

  it("can't be requested while an admin is acting as the user", async () => {
    const user = await createSignedInUser(t.db)
    await t.pool.query('UPDATE sessions SET impersonated_by = $1 WHERE token = $2', ['admin-1', user.token])
    const res = await call('POST', '/me/deletion', user.headers)
    expect(res.statusCode).toBe(403)
    const [session] = (await call('GET', '/me/sessions', user.headers)).json() as { impersonated: boolean }[]
    expect(session.impersonated).toBe(true)
  })
})

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { runMigrations } from './client'

const MIGRATIONS = fileURLToPath(new URL('../../drizzle', import.meta.url))

/** A copy of the migrations folder containing only the first `count` migrations. */
function migrationsUpTo(count: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'ekagram-migrations-'))
  cpSync(MIGRATIONS, dir, { recursive: true })
  const journalPath = join(dir, 'meta', '_journal.json')
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: unknown[] }
  journal.entries = journal.entries.slice(0, count)
  writeFileSync(journalPath, JSON.stringify(journal))
  return dir
}

let t: TestDatabase
let partial: string

beforeAll(async () => {
  // A database created by an older release: start from an empty one, not the migrated template.
  t = await createTestDatabase()
  await t.pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public; DROP SCHEMA IF EXISTS drizzle CASCADE')
  partial = migrationsUpTo(2)
})

afterAll(async () => {
  await t?.destroy()
  rmSync(partial, { recursive: true, force: true })
})

describe('upgrading an existing database', () => {
  it('adds the auth tables to a pre-auth database with data, keeping every row', async () => {
    await runMigrations(t.db, partial)
    await t.pool.query(`
      INSERT INTO tasks (user_id, id, title, due_date, created_at, updated_at)
        VALUES ('legacy-user', 't1', 'Existing task', '2026-01-01', now(), now());
      INSERT INTO user_settings (user_id, key, value, updated_at) VALUES ('other-user', 'workDurationMin', '40', now());
    `)

    await runMigrations(t.db, MIGRATIONS)

    const tasks = await t.pool.query('SELECT user_id, title FROM tasks')
    expect(tasks.rows).toEqual([{ user_id: 'legacy-user', title: 'Existing task' }])
    const placeholders = await t.pool.query('SELECT id, email, email_verified FROM users ORDER BY id')
    expect(placeholders.rows).toEqual([
      { id: 'legacy-user', email: 'legacy-user@migrated.invalid', email_verified: false },
      { id: 'other-user', email: 'other-user@migrated.invalid', email_verified: false }
    ])
    // The foreign keys are in force now: rows for unknown users are rejected.
    await expect(
      t.pool.query(`INSERT INTO tasks (user_id, id, title, due_date, created_at, updated_at)
                    VALUES ('ghost', 't2', 'x', '2026-01-01', now(), now())`)
    ).rejects.toThrow(/foreign key/)
  })
})

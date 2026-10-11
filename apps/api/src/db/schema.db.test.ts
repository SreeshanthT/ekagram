import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { and, eq, sql } from 'drizzle-orm'
import type { FocusSession, Project, SavedFilter, Task } from '@ekagram/contract'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { createUsers } from '../test/factories'
import {
  focusSessionFromRow,
  focusSessionToRow,
  projectFromRow,
  projectToRow,
  savedFilterFromRow,
  savedFilterToRow,
  taskFromRow,
  taskToRow
} from './mappers'
import { focusSessions, projects, savedFilters, SYNCED_TABLES, tasks, userSettings } from './schema'
import { DEMO_USER_ID, seedDemoData } from './seed'

let t: TestDatabase

beforeAll(async () => {
  t = await createTestDatabase()
  await createUsers(t.db, 'u-version', 'u-a', 'u-b', 'u-dup', 'u-rt', 'u-rt2', 'u-order', 'u-iso-a', 'u-iso-b')
})

afterAll(async () => {
  await t.destroy()
})

const task = (overrides: Partial<Task> = {}): Task => ({
  id: 'task-1',
  title: 'Write report',
  notes: 'draft first',
  dueDate: '2026-01-14',
  completed: true,
  createdAt: '2026-01-01T08:00:00.000Z',
  completedAt: '2026-01-02T09:30:00.123Z',
  estimatedPomodoros: 3,
  completedPomodoros: 2,
  priority: true,
  subtasks: [{ id: 's1', title: 'Outline', completed: true }],
  recurrence: { type: 'custom', intervalDays: 3, endDate: '2026-06-01' },
  projectId: 'project-1',
  tags: ['work', 'deep'],
  order: 1736841600000.5,
  updatedAt: '2026-01-02T09:30:00.123Z',
  ...overrides
})

describe('migrations', () => {
  it('create every table and the sync sequence', async () => {
    const { rows } = await t.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name"
    )
    expect(rows.map((r) => r.table_name)).toEqual([
      'accounts',
      'admin_audit_log',
      'admin_step_ups',
      'ai_chat_messages',
      'ai_consents',
      'ai_usage',
      'announcements',
      'calendar_connections',
      'calendar_links',
      'calendar_oauth_states',
      'calendar_skips',
      'catalog_items',
      'catalog_uploads',
      'devices',
      'entitlements',
      'events',
      'focus_sessions',
      'limit_overrides',
      'notes',
      'plan_limits',
      'projects',
      'rate_limits',
      'reminder_deliveries',
      'remote_config',
      'saved_filters',
      'sessions',
      'sync_devices',
      'sync_mutations',
      'sync_watermarks',
      'tasks',
      'user_activity_days',
      'user_settings',
      'users',
      'verifications'
    ])
    const seq = await t.pool.query("SELECT 1 FROM pg_sequences WHERE sequencename = 'sync_version_seq'")
    expect(seq.rowCount).toBe(1)
  })

  it('install the server_version trigger on every synced table', async () => {
    const { rows } = await t.pool.query<{ table: string }>(
      "SELECT event_object_table AS table FROM information_schema.triggers WHERE trigger_name LIKE '%bump_server_version' AND event_manipulation = 'UPDATE' ORDER BY 1"
    )
    expect(rows.map((r) => r.table)).toEqual([...SYNCED_TABLES].sort())
  })
})

describe('server_version', () => {
  it('increases on every insert and update, across tables, even if a write tries to set it', async () => {
    const [inserted] = await t.db.insert(tasks).values(taskToRow('u-version', task())).returning()
    const [project] = await t.db
      .insert(projects)
      .values(
        projectToRow('u-version', {
          id: 'p',
          name: 'P',
          color: '#000000',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z'
        })
      )
      .returning()
    const [updated] = await t.db
      .update(tasks)
      .set({ title: 'Renamed', serverVersion: 1n })
      .where(and(eq(tasks.userId, 'u-version'), eq(tasks.id, 'task-1')))
      .returning()

    expect(project.serverVersion).toBeGreaterThan(inserted.serverVersion)
    expect(updated.serverVersion).toBeGreaterThan(project.serverVersion)
  })
})

describe('commit order of server_version (per user)', () => {
  // Two independent connections, each running its own transaction.
  async function connect() {
    const client = await t.pool.connect()
    return client
  }
  const insertTask = (id: string, userId: string) =>
    `INSERT INTO tasks (user_id, id, title, due_date, created_at, updated_at)
     VALUES ('${userId}', '${id}', 'x', '2026-01-01', now(), now()) RETURNING server_version`
  const settled = <T>(p: Promise<T>) => {
    const state = { done: false }
    void p.then(
      () => (state.done = true),
      () => (state.done = true)
    )
    return state
  }

  it("makes a user's concurrent writer wait, so versions become visible in order", async () => {
    const first = await connect()
    const second = await connect()
    try {
      await first.query('BEGIN')
      const v1 = BigInt((await first.query(insertTask('order-1', 'u-order'))).rows[0].server_version)

      await second.query('BEGIN')
      const pending = second.query(insertTask('order-2', 'u-order'))
      const state = settled(pending)
      await new Promise((r) => setTimeout(r, 300))
      // Still blocked: it can't take a version while the first transaction is uncommitted.
      expect(state.done).toBe(false)

      await first.query('COMMIT')
      const v2 = BigInt((await pending).rows[0].server_version)
      await second.query('COMMIT')
      expect(v2).toBeGreaterThan(v1)
    } finally {
      first.release()
      second.release()
    }
  })

  it("never makes one user's writes wait for another user's transaction", async () => {
    const first = await connect()
    const second = await connect()
    try {
      await first.query('BEGIN')
      await first.query(insertTask('iso-1', 'u-iso-a'))

      await second.query('BEGIN')
      const started = Date.now()
      await second.query(insertTask('iso-2', 'u-iso-b'))
      expect(Date.now() - started).toBeLessThan(1000)

      await second.query('COMMIT')
      await first.query('COMMIT')
    } finally {
      first.release()
      second.release()
    }
  })
})

describe('user-scoped keys', () => {
  it('lets different users use the same client-generated id', async () => {
    await t.db.insert(tasks).values(taskToRow('u-a', task({ id: 'shared-id', title: 'A' })))
    await t.db.insert(tasks).values(taskToRow('u-b', task({ id: 'shared-id', title: 'B' })))

    const rows = await t.db.select().from(tasks).where(eq(tasks.id, 'shared-id'))
    expect(rows.map((r) => [r.userId, r.title]).sort()).toEqual([
      ['u-a', 'A'],
      ['u-b', 'B']
    ])
  })

  it('rejects a duplicate id for the same user', async () => {
    await t.db.insert(tasks).values(taskToRow('u-dup', task({ id: 'dup' })))
    await expect(t.db.insert(tasks).values(taskToRow('u-dup', task({ id: 'dup' })))).rejects.toThrow()
  })
})

describe('mappers round-trip through Postgres', () => {
  it('tasks, including JSON columns, arrays, nulls and fractional order', async () => {
    const full = task({ id: 'rt-full' })
    const minimal = task({
      id: 'rt-min',
      notes: undefined,
      completed: false,
      completedAt: null,
      subtasks: [],
      recurrence: null,
      projectId: null,
      tags: [],
      order: 0
    })
    delete minimal.notes
    await t.db.insert(tasks).values([taskToRow('u-rt', full), taskToRow('u-rt', minimal)])

    const rows = await t.db.select().from(tasks).where(eq(tasks.userId, 'u-rt'))
    const byId = Object.fromEntries(rows.map((r) => [r.id, taskFromRow(r)]))
    expect(byId['rt-full']).toEqual(full)
    expect(byId['rt-min']).toEqual(minimal)
  })

  it('projects, focus sessions and saved filters', async () => {
    const project: Project = {
      id: 'rt-p',
      name: 'Work',
      color: '#1e90ff',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-05T10:00:00.000Z'
    }
    const session: FocusSession = {
      id: 'rt-s',
      taskId: null,
      eventId: 'rt-e',
      startedAt: '2026-01-14T09:00:00.000Z',
      durationSeconds: 1500,
      updatedAt: '2026-01-14T09:25:00.000Z'
    }
    const filter: SavedFilter = {
      id: 'rt-f',
      name: 'Urgent',
      tags: ['urgent', 'work'],
      updatedAt: '2026-01-03T00:00:00.000Z'
    }

    await t.db.insert(projects).values(projectToRow('u-rt2', project))
    await t.db.insert(focusSessions).values(focusSessionToRow('u-rt2', session))
    await t.db.insert(savedFilters).values(savedFilterToRow('u-rt2', filter))

    const [p] = await t.db.select().from(projects).where(eq(projects.userId, 'u-rt2'))
    const [s] = await t.db.select().from(focusSessions).where(eq(focusSessions.userId, 'u-rt2'))
    const [f] = await t.db.select().from(savedFilters).where(eq(savedFilters.userId, 'u-rt2'))
    expect(projectFromRow(p)).toEqual(project)
    expect(focusSessionFromRow(s)).toEqual(session)
    expect(savedFilterFromRow(f)).toEqual(filter)
  })
})

describe('seed', () => {
  it('creates the demo data set and is safe to run again', async () => {
    await seedDemoData(t.db)
    const count = async () => {
      const [row] = await t.db
        .select({ n: sql<number>`count(*)::int` })
        .from(tasks)
        .where(eq(tasks.userId, DEMO_USER_ID))
      return row.n
    }
    const first = await count()
    await seedDemoData(t.db)

    expect(first).toBe(5)
    expect(await count()).toBe(first)
    const settings = await t.db.select().from(userSettings).where(eq(userSettings.userId, DEMO_USER_ID))
    expect(settings.map((s) => [s.key, s.value])).toEqual([['workDurationMin', 50]])
  })
})

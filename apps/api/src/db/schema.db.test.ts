import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { and, eq, sql } from 'drizzle-orm'
import type { FocusSession, Project, SavedFilter, Task } from '@ekagram/contract'
import { createTestDatabase, type TestDatabase } from '../test/db'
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
      'devices',
      'focus_sessions',
      'projects',
      'saved_filters',
      'tasks',
      'user_settings'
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

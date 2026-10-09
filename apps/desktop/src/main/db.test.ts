import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyFileSync, mkdtempSync, rmSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { DatabaseSync } from 'node:sqlite'

vi.mock('electron', () => ({
  app: { getPath: vi.fn() }
}))

import { app } from 'electron'
import * as db from './db'
import { DEFAULT_SETTINGS } from '@ekagram/contract'

let tempDirs: string[] = []

function useTempUserDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pomodoro-db-test-'))
  tempDirs.push(dir)
  vi.mocked(app.getPath).mockReturnValue(dir)
  return dir
}

beforeEach(async () => {
  useTempUserDataDir()
  await db.initDb()
})

afterEach(() => {
  db.closeDb()
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // Windows can briefly hold a memory-mapped sqlite file open past close() - harmless to
      // leave a scratch temp dir behind; each test gets its own freshly-named one regardless.
    }
  }
  tempDirs = []
})

describe('tasks CRUD', () => {
  it('createTask inserts a row that getTasks returns', async () => {
    const task = await db.createTask({ title: 'Write tests', dueDate: '2026-01-01' })
    expect(task.id).toBeTruthy()
    expect(task.title).toBe('Write tests')
    expect(task.completed).toBe(false)
    expect(task.subtasks).toEqual([])

    const all = db.getTasks()
    expect(all).toHaveLength(1)
    expect(all[0]).toEqual(task)
  })

  it('createTask applies defaults for omitted optional fields', async () => {
    const task = await db.createTask({ title: 'Minimal', dueDate: '2026-01-01' })
    expect(task.estimatedPomodoros).toBe(1)
    expect(task.priority).toBe(false)
    expect(task.recurrence).toBeNull()
    expect(task.projectId).toBeNull()
    expect(task.tags).toEqual([])
  })

  it('createTask/updateTask round-trip tags', async () => {
    const task = await db.createTask({ title: 'A', dueDate: '2026-01-01', tags: ['urgent', 'work'] })
    expect(task.tags).toEqual(['urgent', 'work'])
    expect(db.getTasks()[0].tags).toEqual(['urgent', 'work'])

    const updated = await db.updateTask(task.id, { tags: ['home'] })
    expect(updated?.tags).toEqual(['home'])
  })

  it('updateTask patches only the given fields and returns the full updated row', async () => {
    const task = await db.createTask({ title: 'A', dueDate: '2026-01-01' })
    const updated = await db.updateTask(task.id, {
      title: 'B',
      completed: true,
      completedAt: '2026-01-02T00:00:00.000Z'
    })
    expect(updated).toMatchObject({ id: task.id, title: 'B', completed: true, completedAt: '2026-01-02T00:00:00.000Z' })
    // untouched fields survive the patch
    expect(updated?.dueDate).toBe('2026-01-01')
  })

  it('updateTask returns null for a nonexistent id', async () => {
    const result = await db.updateTask('does-not-exist', { title: 'x' })
    expect(result).toBeNull()
  })

  it('updateTask silently ignores unknown/disallowed columns', async () => {
    const task = await db.createTask({ title: 'A', dueDate: '2026-01-01' })
    const updated = await db.updateTask(task.id, {
      // @ts-expect-error deliberately passing a field TaskUpdate doesn't declare
      id: 'attempted-id-overwrite'
    })
    expect(updated?.id).toBe(task.id)
  })

  it('softDeleteTask hides the task from getTasks; restoreTask brings the same row back', async () => {
    const task = await db.createTask({ title: 'A', dueDate: '2026-01-01', estimatedPomodoros: 3 })
    await db.softDeleteTask(task.id)
    expect(db.getTasks()).toHaveLength(0)

    const restored = await db.restoreTask(task.id)
    expect(restored?.id).toBe(task.id)
    expect(restored?.estimatedPomodoros).toBe(3)
    expect(db.getTasks()).toHaveLength(1)
  })

  it('restoreTask returns null for a task that was never soft-deleted or never existed', async () => {
    expect(await db.restoreTask('nope')).toBeNull()
  })

  it('deleteTask (purge) permanently removes the row, restore cannot bring it back', async () => {
    const task = await db.createTask({ title: 'A', dueDate: '2026-01-01' })
    await db.deleteTask(task.id)
    expect(db.getTasks()).toHaveLength(0)
    expect(await db.restoreTask(task.id)).toBeNull()
  })

  it('incrementCompletedPomodoro increments the counter and returns the updated task', async () => {
    const task = await db.createTask({ title: 'A', dueDate: '2026-01-01' })
    const once = await db.incrementCompletedPomodoro(task.id)
    const twice = await db.incrementCompletedPomodoro(task.id)
    expect(once?.completedPomodoros).toBe(1)
    expect(twice?.completedPomodoros).toBe(2)
  })

  it('incrementCompletedPomodoro returns null for a nonexistent task', async () => {
    expect(await db.incrementCompletedPomodoro('nope')).toBeNull()
  })
})

describe('completeRecurringTask', () => {
  it('marks the task completed and spawns the next occurrence as one atomic result', async () => {
    const task = await db.createTask({
      title: 'Daily standup',
      dueDate: '2026-01-01',
      recurrence: { type: 'daily' }
    })
    const result = await db.completeRecurringTask(task.id, '2026-01-01T09:00:00.000Z', {
      title: 'Daily standup',
      dueDate: '2026-01-02',
      recurrence: { type: 'daily' }
    })

    expect(result?.completedTask).toMatchObject({
      id: task.id,
      completed: true,
      completedAt: '2026-01-01T09:00:00.000Z'
    })
    expect(result?.nextTask).toMatchObject({
      completed: false,
      dueDate: '2026-01-02',
      recurrence: { type: 'daily' }
    })
    expect(result?.nextTask.id).not.toBe(task.id)

    const all = db.getTasks()
    expect(all).toHaveLength(2)
  })

  it('returns null without creating a next occurrence if the task does not exist', async () => {
    const result = await db.completeRecurringTask('nope', '2026-01-01T00:00:00.000Z', {
      title: 'x',
      dueDate: '2026-01-01'
    })
    expect(result).toBeNull()
    expect(db.getTasks()).toHaveLength(0)
  })
})

describe('projects CRUD', () => {
  it('createProject/getProjects round-trip', async () => {
    const project = await db.createProject({ name: 'Work', color: '#3555db' })
    expect(db.getProjects()).toEqual([project])
  })

  it('deleteProject removes it and nulls projectId on any tasks that referenced it', async () => {
    const project = await db.createProject({ name: 'Work', color: '#3555db' })
    const task = await db.createTask({ title: 'A', dueDate: '2026-01-01', projectId: project.id })

    await db.deleteProject(project.id)

    expect(db.getProjects()).toHaveLength(0)
    const [reloaded] = db.getTasks()
    expect(reloaded.id).toBe(task.id)
    expect(reloaded.projectId).toBeNull()
  })
})

describe('saved filters', () => {
  it('createSavedFilter/getSavedFilters round-trip', async () => {
    const filter = await db.createSavedFilter({ name: 'Urgent work', tags: ['urgent', 'work'] })
    expect(filter.id).toBeTruthy()
    expect(db.getSavedFilters()).toEqual([filter])
  })

  it('returns an empty list on a fresh db', () => {
    expect(db.getSavedFilters()).toEqual([])
  })

  it('deleteSavedFilter removes only the targeted filter', async () => {
    const a = await db.createSavedFilter({ name: 'A', tags: ['a'] })
    const b = await db.createSavedFilter({ name: 'B', tags: ['b'] })

    await db.deleteSavedFilter(a.id)

    expect(db.getSavedFilters()).toEqual([b])
  })
})

describe('events', () => {
  const standup = {
    title: 'Standup',
    allDay: false,
    start: '2026-10-05T09:00',
    end: '2026-10-05T09:15',
    timeZone: 'Europe/London'
  }

  it('creates events with defaults, keeping wall time and zone as given', async () => {
    const event = await db.createEvent({ ...standup, rrule: 'FREQ=WEEKLY;BYDAY=MO', reminders: [10] })
    expect(event).toMatchObject({
      ...standup,
      notes: '',
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
      exdates: [],
      reminders: [10],
      recurringEventId: null
    })
    const allDay = await db.createEvent({
      title: 'Holiday',
      allDay: true,
      start: '2026-12-25',
      end: '2026-12-26',
      timeZone: 'UTC'
    })
    expect(db.getEvents()).toEqual([event, allDay])
    expect(db.getEvent(event.id)).toEqual(event)
  })

  it('refuses events that break the rules, before storing anything', async () => {
    await expect(db.createEvent({ ...standup, end: '2026-10-05T08:00' })).rejects.toThrow()
    await expect(db.createEvent({ ...standup, timeZone: 'Mars/Olympus' })).rejects.toThrow()
    const event = await db.createEvent(standup)
    await expect(db.updateEvent(event.id, { allDay: true })).rejects.toThrow() // times no longer fit
    expect(db.getEvents()).toEqual([event])
  })

  it('applies edits, skipping ones that change nothing', async () => {
    const event = await db.createEvent(standup)
    expect(await db.updateEvent(event.id, { title: 'Standup' })).toEqual(event)
    const moved = await db.updateEvent(event.id, { start: '2026-10-05T10:00', end: '2026-10-05T10:15', exdates: [] })
    expect(moved).toMatchObject({ start: '2026-10-05T10:00', end: '2026-10-05T10:15' })
    expect(Date.parse(moved!.updatedAt)).toBeGreaterThan(Date.parse(event.updatedAt))
  })

  it('deletes a series with its overrides', async () => {
    const series = await db.createEvent({ ...standup, rrule: 'FREQ=DAILY' })
    const override = await db.createEvent({
      ...standup,
      start: '2026-10-06T11:00',
      end: '2026-10-06T11:15',
      recurringEventId: series.id,
      originalStart: '2026-10-06T09:00'
    })
    const other = await db.createEvent({ ...standup, title: 'Other' })
    expect(db.getEvents().map((e) => e.id)).toContain(override.id)
    await db.deleteEvent(series.id)
    expect(db.getEvents()).toEqual([other])
  })

  it('removes an occurrence from its series when its override is deleted', async () => {
    const series = await db.createEvent({ ...standup, rrule: 'FREQ=DAILY' })
    const override = await db.createEvent({
      ...standup,
      start: '2026-10-06T11:00',
      end: '2026-10-06T11:15',
      recurringEventId: series.id,
      originalStart: '2026-10-06T09:00'
    })
    await db.deleteEvent(override.id)
    expect(db.getEvents()).toEqual([expect.objectContaining({ id: series.id, exdates: ['2026-10-06T09:00'] })])
  })

  it('restores an event deleted in this run as it was: a series with its overrides, an override in its series', async () => {
    const series = await db.createEvent({ ...standup, rrule: 'FREQ=DAILY' })
    const override = await db.createEvent({
      ...standup,
      start: '2026-10-06T11:00',
      end: '2026-10-06T11:15',
      recurringEventId: series.id,
      originalStart: '2026-10-06T09:00'
    })
    await db.deleteEvent(series.id)
    const restored = await db.restoreEvent(series.id)
    expect(restored).toMatchObject({ id: series.id })
    expect(
      db
        .getEvents()
        .map((e) => e.id)
        .sort()
    ).toEqual([series.id, override.id].sort())
    // Once only.
    expect(await db.restoreEvent(series.id)).toBeNull()

    await db.deleteEvent(override.id)
    expect(db.getEvents().find((e) => e.id === series.id)?.exdates).toEqual(['2026-10-06T09:00'])
    await db.restoreEvent(override.id)
    expect(db.getEvents()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: series.id, exdates: [] }),
        expect.objectContaining({ id: override.id })
      ])
    )
    expect(await db.restoreEvent('never-deleted')).toBeNull()
  })

  it('forgets restorable deletes when the database is opened again', async () => {
    const event = await db.createEvent(standup)
    const note = await db.createNote({ kind: 'note', title: 'Gone', body: '' })
    await db.deleteEvent(event.id)
    await db.deleteNote(note.id)
    db.closeDb()
    await db.initDb()
    expect(await db.restoreEvent(event.id)).toBeNull()
    expect(await db.restoreNote(note.id)).toBeNull()
  })

  it('unlinks events from a deleted project, and ignores fields an edit sends as undefined', async () => {
    const project = await db.createProject({ name: 'Work', color: '#4f46e5' })
    const event = await db.createEvent({ ...standup, projectId: project.id, color: '#a8c8ff' })
    await db.deleteProject(project.id)
    expect(db.getEvent(event.id)?.projectId).toBeNull()
    const edited = await db.updateEvent(event.id, { title: 'Renamed', color: undefined })
    expect(edited).toMatchObject({ title: 'Renamed', color: '#a8c8ff' })
  })

  it('adds the events table to a database from before events, keeping its data', async () => {
    const task = await db.createTask({ title: 'Kept', dueDate: '2026-01-01' })
    const path = db.getActiveDbPath()
    db.closeDb()
    const raw = new DatabaseSync(path)
    raw.exec('DROP TABLE events')
    raw.close()

    await db.initDb()
    expect(db.getTasks()).toEqual([task])
    expect(db.getEvents()).toEqual([])
    await db.createEvent(standup)
    expect(db.getEvents()).toHaveLength(1)
  })
})

describe('notes', () => {
  it('creates notes and sticky notes with defaults, newest last', async () => {
    const note = await db.createNote({ kind: 'note', title: 'Ideas', body: '# Plan' })
    const sticky = await db.createNote({ kind: 'sticky', title: '', body: 'Call Sam', color: '#ffd54f' })
    expect(note).toMatchObject({
      kind: 'note',
      title: 'Ideas',
      body: '# Plan',
      color: null,
      pinned: false,
      taskId: null
    })
    expect(note.createdAt).toBe(note.updatedAt)
    expect(db.getNotes()).toEqual([note, sticky])
  })

  it('applies partial edits, stamping updatedAt, and ignores deleted notes', async () => {
    const note = await db.createNote({ kind: 'note', title: 'Ideas', body: '' })
    const edited = await db.updateNote(note.id, { pinned: true, body: 'More', order: -1 })
    expect(edited).toMatchObject({ title: 'Ideas', pinned: true, body: 'More', order: -1 })
    expect(Date.parse(edited!.updatedAt)).toBeGreaterThan(Date.parse(note.updatedAt))
    expect(db.getNotes()).toEqual([edited])

    await db.deleteNote(note.id)
    expect(db.getNotes()).toEqual([])
    expect(await db.updateNote(note.id, { title: 'Back?' })).toBeNull()

    // Deleted in this run: it can be brought back (once), newer than its delete.
    const restored = await db.restoreNote(note.id)
    expect(restored).toMatchObject({ id: note.id, body: 'More' })
    expect(db.getNotes().map((n) => n.id)).toEqual([note.id])
    expect(await db.restoreNote(note.id)).toBeNull()
  })

  it('adds the notes table to a database from before notes, keeping its data', async () => {
    const task = await db.createTask({ title: 'Kept', dueDate: '2026-01-01' })
    const path = db.getActiveDbPath()
    db.closeDb()
    const raw = new DatabaseSync(path)
    raw.exec('DROP TABLE notes')
    raw.close()

    await db.initDb()
    expect(db.getTasks()).toEqual([task])
    expect(db.getNotes()).toEqual([])
    await db.createNote({ kind: 'sticky', title: '', body: 'Works' })
    expect(db.getNotes()).toHaveLength(1)
  })
})

describe('onboarding', () => {
  it('is false on a fresh db', () => {
    expect(db.getOnboardingCompleted()).toBe(false)
  })

  it('setOnboardingCompleted persists true for later reads', async () => {
    await db.setOnboardingCompleted()
    expect(db.getOnboardingCompleted()).toBe(true)
  })
})

describe('settings', () => {
  it('getSettings returns the defaults on a fresh db', () => {
    const settings = db.getSettings()
    expect(settings.workDurationMin).toBe(25)
    expect(settings.countMode).toBe('countdown')
  })

  it('saveSettings persists changes that a later getSettings reflects', async () => {
    const current = db.getSettings()
    await db.saveSettings({ ...current, workDurationMin: 50 })
    expect(db.getSettings().workDurationMin).toBe(50)
  })
})

describe('sessions', () => {
  it('addFocusSession/getSessions round-trip', async () => {
    const session = await db.addFocusSession({
      taskId: null,
      startedAt: '2026-01-01T09:00:00.000Z',
      durationSeconds: 1500
    })
    expect(db.getSessions()).toEqual([session])
    expect(session.eventId).toBeNull()
  })
})

describe('schema migration', () => {
  it('a brand-new db is stamped at the latest schema version without re-running migrations', async () => {
    // initDb() already ran once in beforeEach against a fresh dir; read user_version directly.
    const raw = new DatabaseSync(join(vi.mocked(app.getPath).mock.results.at(-1)!.value, 'data.sqlite'), {
      readOnly: true
    })
    const { user_version: version } = raw.prepare('PRAGMA user_version').get() as { user_version: number }
    raw.close()
    expect(version).toBeGreaterThan(0)
  })

  it('upgrades an existing pre-migration db (no deleted column, user_version 0) in place', async () => {
    db.closeDb()
    const dir = useTempUserDataDir()
    const dbPath = join(dir, 'data.sqlite')

    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, notes TEXT, dueDate TEXT NOT NULL,
        completed INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL, completedAt TEXT,
        estimatedPomodoros INTEGER NOT NULL DEFAULT 1, completedPomodoros INTEGER NOT NULL DEFAULT 0,
        priority INTEGER NOT NULL DEFAULT 0, subtasks TEXT NOT NULL DEFAULT '[]',
        recurrence TEXT, projectId TEXT, "order" INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, createdAt TEXT NOT NULL);
      CREATE TABLE sessions (id TEXT PRIMARY KEY, taskId TEXT, startedAt TEXT NOT NULL, durationSeconds INTEGER NOT NULL);
      CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `)
    legacy
      .prepare(
        `INSERT INTO tasks (id, title, notes, dueDate, completed, createdAt, completedAt, estimatedPomodoros, completedPomodoros, priority, subtasks, recurrence, projectId, "order")
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'legacy-1',
        'Pre-existing task',
        null,
        '2026-01-01',
        0,
        '2026-01-01T00:00:00.000Z',
        null,
        1,
        0,
        0,
        '[]',
        null,
        null,
        0
      )
    legacy.close()

    await db.initDb()

    const tasks = db.getTasks()
    expect(tasks).toHaveLength(1)
    expect(tasks[0].id).toBe('legacy-1')

    const raw = new DatabaseSync(dbPath, { readOnly: true })
    const columns = (raw.prepare('PRAGMA table_info(tasks)').all() as { name: string }[]).map((c) => c.name)
    const { user_version: version } = raw.prepare('PRAGMA user_version').get() as { user_version: number }
    raw.close()
    expect(columns).toEqual(expect.arrayContaining(['updatedAt', 'deletedAt']))
    expect(columns).not.toContain('deleted')
    expect(version).toBeGreaterThan(0)
  })

  it("upgrades a pre-#40 db’s bare-string recurrence ('daily'/'weekly') to the RecurrenceRule object shape", async () => {
    db.closeDb()
    const dir = useTempUserDataDir()
    const dbPath = join(dir, 'data.sqlite')

    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, notes TEXT, dueDate TEXT NOT NULL,
        completed INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL, completedAt TEXT,
        estimatedPomodoros INTEGER NOT NULL DEFAULT 1, completedPomodoros INTEGER NOT NULL DEFAULT 0,
        priority INTEGER NOT NULL DEFAULT 0, subtasks TEXT NOT NULL DEFAULT '[]',
        recurrence TEXT, projectId TEXT, "order" INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, createdAt TEXT NOT NULL);
      CREATE TABLE sessions (id TEXT PRIMARY KEY, taskId TEXT, startedAt TEXT NOT NULL, durationSeconds INTEGER NOT NULL);
      CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      PRAGMA user_version = 1;
    `)
    const insert = legacy.prepare(
      `INSERT INTO tasks (id, title, notes, dueDate, completed, createdAt, completedAt, estimatedPomodoros, completedPomodoros, priority, subtasks, recurrence, projectId, "order")
       VALUES (?, ?, ?, ?, 0, ?, NULL, 1, 0, 0, '[]', ?, NULL, 0)`
    )
    insert.run('daily-task', 'Standup', null, '2026-01-01', '2026-01-01T00:00:00.000Z', 'daily')
    insert.run('weekly-task', 'Review', null, '2026-01-01', '2026-01-01T00:00:00.000Z', 'weekly')
    legacy.close()

    await db.initDb()

    const tasks = db.getTasks()
    expect(tasks.find((t) => t.id === 'daily-task')?.recurrence).toEqual({ type: 'daily' })
    expect(tasks.find((t) => t.id === 'weekly-task')?.recurrence).toEqual({ type: 'weekly' })
  })

  it('upgrades a pre-#39 db (no tags column, user_version 2) in place - existing tasks get tags: []', async () => {
    db.closeDb()
    const dir = useTempUserDataDir()
    const dbPath = join(dir, 'data.sqlite')

    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, notes TEXT, dueDate TEXT NOT NULL,
        completed INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL, completedAt TEXT,
        estimatedPomodoros INTEGER NOT NULL DEFAULT 1, completedPomodoros INTEGER NOT NULL DEFAULT 0,
        priority INTEGER NOT NULL DEFAULT 0, subtasks TEXT NOT NULL DEFAULT '[]',
        recurrence TEXT, projectId TEXT, "order" INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, createdAt TEXT NOT NULL);
      CREATE TABLE sessions (id TEXT PRIMARY KEY, taskId TEXT, startedAt TEXT NOT NULL, durationSeconds INTEGER NOT NULL);
      CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      PRAGMA user_version = 2;
    `)
    legacy
      .prepare(
        `INSERT INTO tasks (id, title, notes, dueDate, completed, createdAt, completedAt, estimatedPomodoros, completedPomodoros, priority, subtasks, recurrence, projectId, "order")
         VALUES (?, ?, NULL, ?, 0, ?, NULL, 1, 0, 0, '[]', NULL, NULL, 0)`
      )
      .run('pre-tags-task', 'Old task', '2026-01-01', '2026-01-01T00:00:00.000Z')
    legacy.close()

    await db.initDb()

    const tasks = db.getTasks()
    expect(tasks.find((t) => t.id === 'pre-tags-task')?.tags).toEqual([])

    const raw = new DatabaseSync(dbPath, { readOnly: true })
    const columns = (raw.prepare('PRAGMA table_info(tasks)').all() as { name: string }[]).map((c) => c.name)
    raw.close()
    expect(columns).toContain('tags')
  })

  it('finalizes a delete left mid-undo by a previous run: the tombstone stays, but undo can not survive a restart', async () => {
    const task = await db.createTask({ title: 'A', dueDate: '2026-01-01' })
    await db.softDeleteTask(task.id)

    // Simulate an app restart against the same db file: re-run initDb without wiping the directory.
    db.closeDb()
    await db.initDb()

    expect(db.getTasks()).toHaveLength(0)
    expect(await db.restoreTask(task.id)).toBeNull()
    const raw = new DatabaseSync(join(vi.mocked(app.getPath).mock.results.at(-1)!.value, 'data.sqlite'), {
      readOnly: true
    })
    const row = raw.prepare('SELECT deletedAt FROM tasks WHERE id = ?').get(task.id) as { deletedAt: string | null }
    raw.close()
    expect(row.deletedAt).toBeTruthy()
  })
})

describe('backup validation', () => {
  it('isValidBackupFile accepts a real Pomodoro Todo database', async () => {
    const dir = vi.mocked(app.getPath).mock.results.at(-1)!.value
    expect(db.isValidBackupFile(join(dir, 'data.sqlite'))).toBe(true)
  })

  it('isValidBackupFile rejects a file missing the expected tables', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pomodoro-db-test-'))
    tempDirs.push(dir)
    const garbagePath = join(dir, 'not-a-backup.sqlite')
    const garbage = new DatabaseSync(garbagePath)
    garbage.exec('CREATE TABLE unrelated (id TEXT)')
    garbage.close()

    expect(db.isValidBackupFile(garbagePath)).toBe(false)
  })

  it('isValidBackupFile rejects a path that is not a sqlite database at all', () => {
    expect(db.isValidBackupFile(join(tmpdir(), 'definitely-does-not-exist.sqlite'))).toBe(false)
  })

  it('backupDatabaseTo writes a snapshot that is itself a valid backup file', async () => {
    await db.createTask({ title: 'A', dueDate: '2026-01-01' })
    const dir = mkdtempSync(join(tmpdir(), 'pomodoro-db-test-'))
    tempDirs.push(dir)
    const snapshotPath = join(dir, 'snapshot.sqlite')

    db.backupDatabaseTo(snapshotPath)

    expect(existsSync(snapshotPath)).toBe(true)
    expect(db.isValidBackupFile(snapshotPath)).toBe(true)
  })

  it('round-trips notes and sticky notes through a backup and restore (#140)', async () => {
    const task = await db.createTask({ title: 'Write report', dueDate: '2026-01-01' })
    await db.createNote({ kind: 'note', title: 'Plan', body: '# Plan\n- [ ] draft', taskId: task.id })
    const sticky = await db.createNote({ kind: 'sticky', title: '', body: 'Call Sam', color: '#a8c8ff' })
    await db.updateNote(sticky.id, { pinned: true, order: -1 })
    const notes = db.getNotes()
    const dir = mkdtempSync(join(tmpdir(), 'pomodoro-db-test-'))
    tempDirs.push(dir)
    const snapshotPath = join(dir, 'snapshot.sqlite')
    db.backupDatabaseTo(snapshotPath)
    db.closeDb()

    // A restore copies the backup into place; the app then starts on it.
    const restoredDir = useTempUserDataDir()
    copyFileSync(snapshotPath, join(restoredDir, 'data.sqlite'))
    await db.initDb()
    expect(db.getNotes()).toEqual(notes)
  })
})

/** Column definitions per table, for comparing a migrated db's schema with a fresh one. */
function schemaOf(dbPath: string): Record<string, unknown[]> {
  const raw = new DatabaseSync(dbPath, { readOnly: true })
  const tables = (
    raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]
  ).map((t) => t.name)
  const schema = Object.fromEntries(tables.map((t) => [t, raw.prepare(`PRAGMA table_info(${t})`).all()]))
  raw.close()
  return schema
}

function currentDbPath(): string {
  return join(vi.mocked(app.getPath).mock.results.at(-1)!.value, 'data.sqlite')
}

/** A database as the app left it at schema version 3 (before #100). */
function createV3Database(dbPath: string): void {
  const legacy = new DatabaseSync(dbPath)
  legacy.exec(`
    CREATE TABLE tasks (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, notes TEXT, dueDate TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL, completedAt TEXT,
      estimatedPomodoros INTEGER NOT NULL DEFAULT 1, completedPomodoros INTEGER NOT NULL DEFAULT 0,
      priority INTEGER NOT NULL DEFAULT 0, subtasks TEXT NOT NULL DEFAULT '[]',
      recurrence TEXT, projectId TEXT, "order" INTEGER NOT NULL DEFAULT 0,
      deleted INTEGER NOT NULL DEFAULT 0, tags TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, createdAt TEXT NOT NULL);
    CREATE TABLE sessions (id TEXT PRIMARY KEY, taskId TEXT, startedAt TEXT NOT NULL, durationSeconds INTEGER NOT NULL);
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    PRAGMA user_version = 3;
  `)
  const insertTask = legacy.prepare(
    `INSERT INTO tasks (id, title, notes, dueDate, completed, createdAt, completedAt, estimatedPomodoros, completedPomodoros, priority, subtasks, recurrence, projectId, "order", deleted, tags)
     VALUES (?, ?, ?, '2026-01-14', ?, ?, ?, 3, 2, 1, ?, ?, 'p1', 7, ?, ?)`
  )
  insertTask.run(
    'kept',
    'Write report',
    'some notes',
    1,
    '2026-01-01T08:00:00.000Z',
    '2026-01-02T09:00:00.000Z',
    JSON.stringify([{ id: 's1', title: 'Outline', completed: true }]),
    JSON.stringify({ type: 'custom', intervalDays: 3 }),
    0,
    JSON.stringify(['work'])
  )
  insertTask.run(
    'mid-undo',
    'Deleted just before quitting',
    null,
    0,
    '2026-01-01T08:00:00.000Z',
    null,
    '[]',
    null,
    1,
    '[]'
  )
  legacy.prepare("INSERT INTO projects VALUES ('p1', 'Work', '#1e90ff', '2025-12-01T00:00:00.000Z')").run()
  legacy.prepare("INSERT INTO sessions VALUES ('sess1', 'kept', '2026-01-02T08:30:00.000Z', 1500)").run()
  const kv = legacy.prepare('INSERT INTO kv (key, value) VALUES (?, ?)')
  kv.run(
    'savedFilters',
    JSON.stringify([
      { id: 'f1', name: 'Urgent', tags: ['urgent'] },
      { id: 'f2', name: 'Work', tags: ['work', 'deep'] }
    ])
  )
  // A saved settings blob: two changed values, the rest equal to the defaults, plus a key from an
  // older release that no longer exists.
  kv.run(
    'settings',
    JSON.stringify({ ...DEFAULT_SETTINGS, workDurationMin: 50, dialBackground: 'ocean', legacyKey: 1 })
  )
  kv.run('onboardingCompleted', 'true')
  legacy.close()
}

describe('sync-ready schema (#100)', () => {
  it('migrates a v3 database without losing data, into exactly the fresh schema', async () => {
    const freshPath = currentDbPath()
    db.closeDb()
    const dbPath = join(useTempUserDataDir(), 'data.sqlite')
    createV3Database(dbPath)

    await db.initDb()

    expect(db.getTasks()).toEqual([
      {
        id: 'kept',
        title: 'Write report',
        notes: 'some notes',
        dueDate: '2026-01-14',
        completed: true,
        createdAt: '2026-01-01T08:00:00.000Z',
        completedAt: '2026-01-02T09:00:00.000Z',
        estimatedPomodoros: 3,
        completedPomodoros: 2,
        priority: true,
        subtasks: [{ id: 's1', title: 'Outline', completed: true }],
        recurrence: { type: 'custom', intervalDays: 3 },
        projectId: 'p1',
        tags: ['work'],
        order: 7,
        updatedAt: '2026-01-01T08:00:00.000Z'
      }
    ])
    expect(db.getProjects()).toEqual([
      {
        id: 'p1',
        name: 'Work',
        color: '#1e90ff',
        createdAt: '2025-12-01T00:00:00.000Z',
        updatedAt: '2025-12-01T00:00:00.000Z'
      }
    ])
    expect(db.getSessions()).toEqual([
      {
        id: 'sess1',
        taskId: 'kept',
        eventId: null,
        startedAt: '2026-01-02T08:30:00.000Z',
        durationSeconds: 1500,
        updatedAt: '2026-01-02T08:30:00.000Z'
      }
    ])
    expect(db.getSavedFilters().map(({ id, name, tags }) => ({ id, name, tags }))).toEqual([
      { id: 'f1', name: 'Urgent', tags: ['urgent'] },
      { id: 'f2', name: 'Work', tags: ['work', 'deep'] }
    ])
    expect(db.getSettings()).toEqual({ ...DEFAULT_SETTINGS, workDurationMin: 50, dialBackground: 'ocean' })
    expect(db.getOnboardingCompleted()).toBe(true)

    // Only the two changed settings became rows; the kv blobs are gone; device-local kv stays.
    const raw = new DatabaseSync(dbPath, { readOnly: true })
    const settingKeys = (raw.prepare('SELECT key FROM settings ORDER BY key').all() as { key: string }[]).map(
      (r) => r.key
    )
    const kvKeys = (raw.prepare('SELECT key FROM kv').all() as { key: string }[]).map((r) => r.key)
    const { user_version: version } = raw.prepare('PRAGMA user_version').get() as { user_version: number }
    raw.close()
    expect(settingKeys).toEqual(['dialBackground', 'workDurationMin'])
    expect(kvKeys).toEqual(['onboardingCompleted'])
    expect(version).toBe(5)

    expect(schemaOf(dbPath)).toEqual(schemaOf(freshPath))
  })

  it('adds the time-blocked event to a v4 database’s sessions (#145), keeping them', async () => {
    const dbPath = currentDbPath()
    await db.addFocusSession({ taskId: null, startedAt: '2026-01-01T09:00:00.000Z', durationSeconds: 1500 })
    db.closeDb()
    const raw = new DatabaseSync(dbPath)
    raw.exec('ALTER TABLE sessions DROP COLUMN eventId; PRAGMA user_version = 4;')
    raw.close()

    await db.initDb()

    expect(db.getSessions()).toEqual([expect.objectContaining({ durationSeconds: 1500, eventId: null })])
    const session = await db.addFocusSession({
      taskId: null,
      eventId: 'event-1',
      startedAt: '2026-01-02T09:00:00.000Z',
      durationSeconds: 600
    })
    expect(db.getSessions()).toContainEqual(session)
    expect(session.eventId).toBe('event-1')
  })

  it('stamps updatedAt on writes that change a task, and leaves it alone otherwise', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-03-01T10:00:00.000Z'))
      const task = await db.createTask({ title: 'A', dueDate: '2026-03-01' })
      expect(task.updatedAt).toBe('2026-03-01T10:00:00.000Z')

      vi.setSystemTime(new Date('2026-03-01T11:00:00.000Z'))
      expect((await db.updateTask(task.id, { title: 'B' }))?.updatedAt).toBe('2026-03-01T11:00:00.000Z')

      vi.setSystemTime(new Date('2026-03-01T12:00:00.000Z'))
      // Only disallowed columns: nothing is written, so nothing is stamped.
      expect((await db.updateTask(task.id, { id: 'x' } as never))?.updatedAt).toBe('2026-03-01T11:00:00.000Z')
      expect((await db.incrementCompletedPomodoro(task.id))?.updatedAt).toBe('2026-03-01T12:00:00.000Z')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps finished deletes as tombstones that reads, updates and undo all ignore', async () => {
    const task = await db.createTask({ title: 'A', dueDate: '2026-01-01' })
    await db.deleteTask(task.id)

    expect(db.getTasks()).toHaveLength(0)
    expect(await db.updateTask(task.id, { title: 'B' })).toBeNull()
    expect(await db.incrementCompletedPomodoro(task.id)).toBeNull()
    expect(await db.restoreTask(task.id)).toBeNull()

    const raw = new DatabaseSync(currentDbPath(), { readOnly: true })
    const row = raw.prepare('SELECT title, deletedAt FROM tasks WHERE id = ?').get(task.id) as {
      title: string
      deletedAt: string | null
    }
    raw.close()
    expect(row.title).toBe('A')
    expect(row.deletedAt).toBeTruthy()
  })

  it('tombstones projects and saved filters instead of removing them', async () => {
    const project = await db.createProject({ name: 'Work', color: '#1e90ff' })
    const task = await db.createTask({ title: 'A', dueDate: '2026-01-01', projectId: project.id })
    const filter = await db.createSavedFilter({ name: 'Urgent', tags: ['urgent'] })

    await db.deleteProject(project.id)
    await db.deleteSavedFilter(filter.id)

    expect(db.getProjects()).toEqual([])
    expect(db.getSavedFilters()).toEqual([])
    expect(db.getTasks().find((t) => t.id === task.id)?.projectId).toBeNull()

    const raw = new DatabaseSync(currentDbPath(), { readOnly: true })
    const tombstones = [
      raw.prepare('SELECT deletedAt FROM projects WHERE id = ?').get(project.id),
      raw.prepare('SELECT deletedAt FROM saved_filters WHERE id = ?').get(filter.id)
    ] as { deletedAt: string | null }[]
    raw.close()
    expect(tombstones.every((t) => !!t.deletedAt)).toBe(true)
  })

  it('purges tombstones older than the retention window at startup, keeping newer ones', async () => {
    const dbPath = currentDbPath()
    const oldTask = await db.createTask({ title: 'old', dueDate: '2026-01-01' })
    const recentTask = await db.createTask({ title: 'recent', dueDate: '2026-01-01' })
    await db.deleteTask(oldTask.id)
    await db.deleteTask(recentTask.id)
    db.closeDb()

    const raw = new DatabaseSync(dbPath)
    const longAgo = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString()
    raw.prepare('UPDATE tasks SET deletedAt = ? WHERE id = ?').run(longAgo, oldTask.id)
    raw.close()

    await db.initDb()

    const check = new DatabaseSync(dbPath, { readOnly: true })
    const ids = (check.prepare('SELECT id FROM tasks').all() as { id: string }[]).map((r) => r.id)
    check.close()
    expect(ids).toEqual([recentTask.id])
  })

  it('stores settings per key, stamping only the settings that actually changed', async () => {
    const dbPath = currentDbPath()
    const rows = () => {
      const raw = new DatabaseSync(dbPath, { readOnly: true })
      const result = raw.prepare('SELECT key, value, updatedAt FROM settings ORDER BY key').all() as {
        key: string
        value: string
        updatedAt: string
      }[]
      raw.close()
      return result
    }
    expect(rows()).toEqual([])

    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-03-01T10:00:00.000Z'))
      await db.saveSettings({ ...DEFAULT_SETTINGS, workDurationMin: 40 })
      expect(rows()).toEqual([{ key: 'workDurationMin', value: '40', updatedAt: '2026-03-01T10:00:00.000Z' }])

      vi.setSystemTime(new Date('2026-03-01T11:00:00.000Z'))
      await db.saveSettings({ ...DEFAULT_SETTINGS, workDurationMin: 40, chimeVolume: 0.2 })
      expect(rows()).toEqual([
        { key: 'chimeVolume', value: '0.2', updatedAt: '2026-03-01T11:00:00.000Z' },
        // Unchanged, so it keeps its original timestamp.
        { key: 'workDurationMin', value: '40', updatedAt: '2026-03-01T10:00:00.000Z' }
      ])

      // Setting a value back to its default is still a change worth syncing, so it stays a row.
      vi.setSystemTime(new Date('2026-03-01T12:00:00.000Z'))
      await db.saveSettings({ ...DEFAULT_SETTINGS, chimeVolume: 0.2 })
      expect(rows().find((r) => r.key === 'workDurationMin')).toEqual({
        key: 'workDurationMin',
        value: String(DEFAULT_SETTINGS.workDurationMin),
        updatedAt: '2026-03-01T12:00:00.000Z'
      })
      expect(db.getSettings()).toEqual({ ...DEFAULT_SETTINGS, chimeVolume: 0.2 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('accepts a pre-#100 backup file, which initDb then migrates after restore', async () => {
    db.closeDb()
    const dir = useTempUserDataDir()
    const dbPath = join(dir, 'data.sqlite')
    createV3Database(dbPath)
    expect(db.isValidBackupFile(dbPath)).toBe(true)

    await db.initDb()
    expect(db.getTasks().map((t) => t.id)).toEqual(['kept'])

    const snapshot = join(dir, 'snapshot.sqlite')
    db.backupDatabaseTo(snapshot)
    expect(db.isValidBackupFile(snapshot)).toBe(true)
  })
})

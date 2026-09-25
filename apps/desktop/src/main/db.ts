import { app } from 'electron'
import { join } from 'path'
import { existsSync, readFileSync } from 'fs'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'crypto'
import type {
  FocusSession,
  NewProject,
  NewSavedFilter,
  NewTask,
  Project,
  SavedFilter,
  Settings,
  Task,
  TaskUpdate
} from '@ekagram/contract'
import { DEFAULT_SETTINGS } from '@ekagram/contract'
import { log } from './logger'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notes TEXT,
  dueDate TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0,
  createdAt TEXT NOT NULL,
  completedAt TEXT,
  estimatedPomodoros INTEGER NOT NULL DEFAULT 1,
  completedPomodoros INTEGER NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 0,
  subtasks TEXT NOT NULL DEFAULT '[]',
  recurrence TEXT,
  projectId TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  "order" INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  taskId TEXT,
  startedAt TEXT NOT NULL,
  durationSeconds INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`

let db: DatabaseSync

interface TaskRow {
  id: string
  title: string
  notes: string | null
  dueDate: string
  completed: number
  createdAt: string
  completedAt: string | null
  estimatedPomodoros: number
  completedPomodoros: number
  priority: number
  subtasks: string
  recurrence: string | null
  projectId: string | null
  tags: string
  order: number
  deleted: number
}

function rowToTask(row: TaskRow): Task {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes ?? undefined,
    dueDate: row.dueDate,
    completed: !!row.completed,
    createdAt: row.createdAt,
    completedAt: row.completedAt,
    estimatedPomodoros: row.estimatedPomodoros,
    completedPomodoros: row.completedPomodoros,
    priority: !!row.priority,
    subtasks: JSON.parse(row.subtasks),
    recurrence: row.recurrence ? (JSON.parse(row.recurrence) as Task['recurrence']) : null,
    projectId: row.projectId,
    tags: JSON.parse(row.tags),
    order: row.order
  }
}

function getDbPath(): string {
  return join(app.getPath('userData'), 'data.sqlite')
}

/** Runs fn inside BEGIN/COMMIT, rolling back if it throws, so a mid-operation crash can't leave partial writes. */
function runInTransaction<T>(fn: () => T): T {
  db.exec('BEGIN')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

interface Migration {
  version: number
  /** The delta needed to bring an *existing* db from version - 1 up to version. SCHEMA already
   *  reflects this change for brand-new databases, so this only ever runs against older installs. */
  migrate: () => void
}

// Append-only: each entry is a one-way step applied in order, tracked via PRAGMA user_version.
// Never edit a past entry's migrate() once it has shipped - add a new one instead.
const MIGRATIONS: Migration[] = [
  {
    version: 1,
    migrate: () => db.exec('ALTER TABLE tasks ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0')
  },
  {
    // Pre-#40 rows stored recurrence as a bare 'daily' | 'weekly' string; from here on it's a
    // JSON-encoded RecurrenceRule object (mirroring how `subtasks` is already stored), so monthly/
    // custom-interval/end-date recurrence has somewhere to live.
    version: 2,
    migrate: () => {
      const rows = db.prepare('SELECT id, recurrence FROM tasks WHERE recurrence IS NOT NULL').all() as {
        id: string
        recurrence: string
      }[]
      const update = db.prepare('UPDATE tasks SET recurrence = ? WHERE id = ?')
      for (const row of rows) {
        if (row.recurrence === 'daily' || row.recurrence === 'weekly') {
          update.run(JSON.stringify({ type: row.recurrence }), row.id)
        }
      }
    }
  },
  {
    version: 3,
    migrate: () => db.exec("ALTER TABLE tasks ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'")
  }
]

const LATEST_SCHEMA_VERSION = MIGRATIONS.reduce((max, m) => Math.max(max, m.version), 0)

/** Brings the db up to LATEST_SCHEMA_VERSION. A brand-new db is created by SCHEMA already at the
 *  latest shape, so it just gets stamped with that version; an existing db runs whatever migrations
 *  it hasn't seen yet, oldest first, each in its own transaction. */
function runMigrations(isNewDb: boolean): void {
  if (isNewDb) {
    db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION}`)
    return
  }

  const { user_version: currentVersion } = db.prepare('PRAGMA user_version').get() as { user_version: number }
  const pending = MIGRATIONS.filter((m) => m.version > currentVersion).sort((a, b) => a.version - b.version)
  for (const migration of pending) {
    runInTransaction(() => {
      migration.migrate()
      db.exec(`PRAGMA user_version = ${migration.version}`)
    })
  }
}

/** The legacy lowdb JSON file predates the RecurrenceRule object shape - it may hold a bare
 *  'daily' | 'weekly' string (or, from a normal current-format export, an already-JSON-shaped
 *  object as unknown). Either way, normalize to the JSON-encoded column format tasks now use. */
function normalizeLegacyRecurrence(value: unknown): string | null {
  if (!value) return null
  if (typeof value === 'string') return JSON.stringify({ type: value })
  return JSON.stringify(value)
}

/** One-time import from the pre-SQLite lowdb JSON file, if this is a fresh SQLite db and the old file exists. */
function migrateFromLegacyJson(): void {
  const legacyPath = join(app.getPath('userData'), 'db.json')
  if (!existsSync(legacyPath)) return

  try {
    const legacy = JSON.parse(readFileSync(legacyPath, 'utf-8')) as {
      tasks?: Task[]
      settings?: Settings
      sessions?: FocusSession[]
      projects?: Project[]
    }

    runInTransaction(() => {
      const insertTask = db.prepare(
        `INSERT INTO tasks (id, title, notes, dueDate, completed, createdAt, completedAt, estimatedPomodoros, completedPomodoros, priority, subtasks, recurrence, projectId, tags, "order")
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const t of legacy.tasks ?? []) {
        insertTask.run(
          t.id,
          t.title,
          t.notes ?? null,
          t.dueDate,
          t.completed ? 1 : 0,
          t.createdAt,
          t.completedAt,
          t.estimatedPomodoros ?? 1,
          t.completedPomodoros ?? 0,
          t.priority ? 1 : 0,
          JSON.stringify(t.subtasks ?? []),
          normalizeLegacyRecurrence(t.recurrence),
          t.projectId ?? null,
          JSON.stringify(t.tags ?? []),
          t.order ?? Date.now()
        )
      }

      const insertProject = db.prepare('INSERT INTO projects (id, name, color, createdAt) VALUES (?, ?, ?, ?)')
      for (const p of legacy.projects ?? []) insertProject.run(p.id, p.name, p.color, p.createdAt)

      const insertSession = db.prepare(
        'INSERT INTO sessions (id, taskId, startedAt, durationSeconds) VALUES (?, ?, ?, ?)'
      )
      for (const s of legacy.sessions ?? []) insertSession.run(s.id, s.taskId, s.startedAt, s.durationSeconds)

      if (legacy.settings) {
        db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(
          'settings',
          JSON.stringify(legacy.settings)
        )
      }
    })
  } catch (err) {
    log.error('Failed to migrate legacy db.json into SQLite', err)
  }
}

export async function initDb(): Promise<void> {
  const dbPath = getDbPath()
  const isNewDb = !existsSync(dbPath)

  db = new DatabaseSync(dbPath)
  db.exec(SCHEMA)
  runMigrations(isNewDb)

  // Any row still marked deleted at startup is from an undo window that never got to finish
  // (e.g. the app quit within it) — undo can't survive a restart anyway, so purge it now
  // rather than leaving it soft-deleted forever.
  db.exec('DELETE FROM tasks WHERE deleted = 1')

  if (isNewDb) migrateFromLegacyJson()

  const settingsRow = db.prepare('SELECT value FROM kv WHERE key = ?').get('settings') as { value: string } | undefined
  const saved = settingsRow ? (JSON.parse(settingsRow.value) as Partial<Settings>) : {}
  // rebuilding from DEFAULT_SETTINGS' own keys merges in new fields and drops stale ones no longer part of Settings
  const merged = Object.fromEntries(
    (Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]).map((key) => [key, saved[key] ?? DEFAULT_SETTINGS[key]])
  ) as unknown as Settings
  db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run('settings', JSON.stringify(merged))
}

export function getTasks(): Task[] {
  const rows = db.prepare('SELECT * FROM tasks WHERE deleted = 0').all() as unknown as TaskRow[]
  return rows.map(rowToTask)
}

function insertTaskRow(input: NewTask): Task {
  const now = new Date().toISOString()
  const task: Task = {
    id: randomUUID(),
    title: input.title,
    notes: input.notes,
    dueDate: input.dueDate,
    completed: false,
    createdAt: now,
    completedAt: null,
    estimatedPomodoros: input.estimatedPomodoros ?? 1,
    completedPomodoros: 0,
    priority: input.priority ?? false,
    subtasks: input.subtasks ?? [],
    recurrence: input.recurrence ?? null,
    projectId: input.projectId ?? null,
    tags: input.tags ?? [],
    order: Date.now()
  }
  db.prepare(
    `INSERT INTO tasks (id, title, notes, dueDate, completed, createdAt, completedAt, estimatedPomodoros, completedPomodoros, priority, subtasks, recurrence, projectId, tags, "order")
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    task.id,
    task.title,
    task.notes ?? null,
    task.dueDate,
    task.completed ? 1 : 0,
    task.createdAt,
    task.completedAt,
    task.estimatedPomodoros,
    task.completedPomodoros,
    task.priority ? 1 : 0,
    JSON.stringify(task.subtasks),
    task.recurrence ? JSON.stringify(task.recurrence) : null,
    task.projectId,
    JSON.stringify(task.tags),
    task.order
  )
  return task
}

export async function createTask(input: NewTask): Promise<Task> {
  return insertTaskRow(input)
}

export interface CompleteRecurringResult {
  completedTask: Task
  nextTask: Task
}

/** Marks a task completed and spawns its next occurrence as a single atomic operation. */
export async function completeRecurringTask(
  id: string,
  completedAt: string,
  nextOccurrence: NewTask
): Promise<CompleteRecurringResult | null> {
  const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as TaskRow | undefined
  if (!existing) return null

  return runInTransaction(() => {
    db.prepare('UPDATE tasks SET completed = 1, completedAt = ? WHERE id = ?').run(completedAt, id)
    const completedRow = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as TaskRow
    const nextTask = insertTaskRow(nextOccurrence)
    return { completedTask: rowToTask(completedRow), nextTask }
  })
}

const BOOLEAN_TASK_FIELDS = new Set<keyof TaskUpdate>(['completed', 'priority'])

const ALLOWED_TASK_COLUMNS = new Set<keyof TaskUpdate>([
  'title',
  'notes',
  'dueDate',
  'completed',
  'completedAt',
  'estimatedPomodoros',
  'completedPomodoros',
  'priority',
  'subtasks',
  'recurrence',
  'projectId',
  'tags',
  'order'
])

export async function updateTask(id: string, updates: TaskUpdate): Promise<Task | null> {
  const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as TaskRow | undefined
  if (!existing) return null

  const sets: string[] = []
  const values: unknown[] = []
  for (const [key, value] of Object.entries(updates) as [keyof TaskUpdate, unknown][]) {
    if (!ALLOWED_TASK_COLUMNS.has(key)) continue
    const column = key === 'order' ? '"order"' : key
    sets.push(`${column} = ?`)
    if (BOOLEAN_TASK_FIELDS.has(key)) values.push(value ? 1 : 0)
    else if (key === 'subtasks' || key === 'tags') values.push(JSON.stringify(value))
    else if (key === 'recurrence') values.push(value ? JSON.stringify(value) : null)
    else values.push(value ?? null)
  }

  if (sets.length > 0) {
    values.push(id)
    db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...(values as (string | number | null)[]))
  }

  const updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as TaskRow
  return rowToTask(updated)
}

/** Marks a task deleted without removing its row, so undo can restore it (same id, same completedPomodoros,
 *  and any FocusSession rows that reference it stay valid). Permanent removal is `deleteTask`. */
export async function softDeleteTask(id: string): Promise<void> {
  db.prepare('UPDATE tasks SET deleted = 1 WHERE id = ?').run(id)
}

/** Reverses `softDeleteTask`. Returns the restored task, or null if the task no longer exists. */
export async function restoreTask(id: string): Promise<Task | null> {
  db.prepare('UPDATE tasks SET deleted = 0 WHERE id = ?').run(id)
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as TaskRow | undefined
  return row ? rowToTask(row) : null
}

/** Permanently removes a task row. Used for real (non-undoable) deletes and to purge soft-deleted tasks once their undo window has passed. */
export async function deleteTask(id: string): Promise<void> {
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id)
}

export async function incrementCompletedPomodoro(id: string): Promise<Task | null> {
  db.prepare('UPDATE tasks SET completedPomodoros = completedPomodoros + 1 WHERE id = ?').run(id)
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as TaskRow | undefined
  return row ? rowToTask(row) : null
}

export function getSettings(): Settings {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get('settings') as { value: string }
  return JSON.parse(row.value)
}

export async function saveSettings(settings: Settings): Promise<Settings> {
  db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run('settings', JSON.stringify(settings))
  return settings
}

export function getSessions(): FocusSession[] {
  return db.prepare('SELECT * FROM sessions').all() as unknown as FocusSession[]
}

export async function addFocusSession(input: Omit<FocusSession, 'id'>): Promise<FocusSession> {
  const session: FocusSession = { id: randomUUID(), ...input }
  db.prepare('INSERT INTO sessions (id, taskId, startedAt, durationSeconds) VALUES (?, ?, ?, ?)').run(
    session.id,
    session.taskId,
    session.startedAt,
    session.durationSeconds
  )
  return session
}

export function getProjects(): Project[] {
  return db.prepare('SELECT * FROM projects').all() as unknown as Project[]
}

export async function createProject(input: NewProject): Promise<Project> {
  const project: Project = {
    id: randomUUID(),
    name: input.name,
    color: input.color,
    createdAt: new Date().toISOString()
  }
  db.prepare('INSERT INTO projects (id, name, color, createdAt) VALUES (?, ?, ?, ?)').run(
    project.id,
    project.name,
    project.color,
    project.createdAt
  )
  return project
}

export async function deleteProject(id: string): Promise<void> {
  runInTransaction(() => {
    db.prepare('DELETE FROM projects WHERE id = ?').run(id)
    db.prepare('UPDATE tasks SET projectId = NULL WHERE projectId = ?').run(id)
  })
}

const SAVED_FILTERS_KV_KEY = 'savedFilters'

/** Saved filters are a small, user-curated list, so - like settings - they live as a single JSON
 *  blob under the kv table rather than getting their own table. */
export function getSavedFilters(): SavedFilter[] {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(SAVED_FILTERS_KV_KEY) as
    { value: string } | undefined
  return row ? (JSON.parse(row.value) as SavedFilter[]) : []
}

function saveSavedFilters(filters: SavedFilter[]): void {
  db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(SAVED_FILTERS_KV_KEY, JSON.stringify(filters))
}

export async function createSavedFilter(input: NewSavedFilter): Promise<SavedFilter> {
  const filter: SavedFilter = { id: randomUUID(), name: input.name, tags: input.tags }
  saveSavedFilters([...getSavedFilters(), filter])
  return filter
}

export async function deleteSavedFilter(id: string): Promise<void> {
  saveSavedFilters(getSavedFilters().filter((f) => f.id !== id))
}

const ONBOARDING_KV_KEY = 'onboardingCompleted'

/** false (never seen the walkthrough) unless a kv row explicitly says otherwise - a brand-new db
 *  has no row for this key at all, which must read as "not completed". */
export function getOnboardingCompleted(): boolean {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(ONBOARDING_KV_KEY) as { value: string } | undefined
  return row?.value === 'true'
}

export async function setOnboardingCompleted(): Promise<void> {
  db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(ONBOARDING_KV_KEY, 'true')
}

/** Writes a consistent snapshot of the live database to destPath, safe to call while the app is running. */
export function backupDatabaseTo(destPath: string): void {
  const escaped = destPath.replace(/'/g, "''")
  db.exec(`VACUUM INTO '${escaped}'`)
}

const REQUIRED_TABLES = ['tasks', 'projects', 'sessions', 'kv']

/** Opens candidatePath read-only and checks it has the tables this app expects, without touching the live db. */
export function isValidBackupFile(candidatePath: string): boolean {
  let candidate: DatabaseSync | undefined
  try {
    candidate = new DatabaseSync(candidatePath, { readOnly: true })
    const tables = new Set(
      (candidate.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
        (row) => row.name
      )
    )
    return REQUIRED_TABLES.every((name) => tables.has(name))
  } catch {
    return false
  } finally {
    candidate?.close()
  }
}

export function getActiveDbPath(): string {
  return getDbPath()
}

export function closeDb(): void {
  db.close()
}

import { app } from 'electron'
import { join } from 'path'
import { existsSync, readFileSync } from 'fs'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'crypto'
import type {
  DeletableSyncEntity,
  FocusSession,
  CalendarEvent,
  EventUpdate,
  NewEvent,
  NewNote,
  NewProject,
  NewSavedFilter,
  NewTask,
  Note,
  NoteUpdate,
  Project,
  SavedFilter,
  Settings,
  SyncMutation,
  Task,
  TaskUpdate
} from '@ekagram/contract'
import { DEFAULT_SETTINGS, EVENT_FIELDS, eventFromNew, eventSchema } from '@ekagram/contract'
import { mutationRecordId } from '@ekagram/sync-client'
import { log } from './logger'

// Sync-ready storage (ADR 0004). Every synced row carries `updatedAt`, stamped on each write, and a
// `deletedAt` tombstone instead of being removed, so a deletion can later be pushed to the server.
// Reads never return tombstones. Tombstones older than TOMBSTONE_RETENTION_DAYS are purged at
// startup. `kv` holds device-local state that is never synced (e.g. onboarding).
//
// Remote mode (#120): while sync is enabled, every local write also queues its sync mutation in the
// `outbox`, in the same transaction, for the sync engine to push (see sync/storage.ts). Changes
// pulled from the server are written by the sync adapter directly and are not queued.

// Table definitions shared by SCHEMA (new databases) and the migrations that rebuild tables, so a
// migrated database ends up with exactly the same shape as a fresh one.
const tasksTable = (name: string) => `
CREATE TABLE IF NOT EXISTS ${name} (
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
  updatedAt TEXT NOT NULL,
  deletedAt TEXT
);`

const projectsTable = (name: string) => `
CREATE TABLE IF NOT EXISTS ${name} (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  deletedAt TEXT
);`

const sessionsTable = (name: string) => `
CREATE TABLE IF NOT EXISTS ${name} (
  id TEXT PRIMARY KEY,
  taskId TEXT,
  startedAt TEXT NOT NULL,
  durationSeconds INTEGER NOT NULL,
  updatedAt TEXT NOT NULL,
  deletedAt TEXT,
  eventId TEXT
);`

const SCHEMA = `
${tasksTable('tasks')}
${projectsTable('projects')}
${sessionsTable('sessions')}
CREATE TABLE IF NOT EXISTS saved_filters (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  tags TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  deletedAt TEXT
);
-- Notes and sticky notes (#136). Added after the first release: CREATE TABLE IF NOT EXISTS adds it to
-- existing databases at startup, so it needs no migration.
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  color TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  taskId TEXT,
  eventId TEXT,
  "order" REAL NOT NULL DEFAULT 0,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  deletedAt TEXT
);
-- Calendar events (#141): times as the event keeps them (local wall time in its zone, or dates for
-- all-day events), lists as JSON. Added by CREATE TABLE IF NOT EXISTS, like notes.
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  allDay INTEGER NOT NULL DEFAULT 0,
  start TEXT NOT NULL,
  "end" TEXT NOT NULL,
  timeZone TEXT NOT NULL,
  rrule TEXT,
  exdates TEXT NOT NULL DEFAULT '[]',
  recurringEventId TEXT,
  originalStart TEXT,
  reminders TEXT NOT NULL DEFAULT '[]',
  color TEXT,
  projectId TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  deletedAt TEXT
);
CREATE INDEX IF NOT EXISTS events_series ON events (recurringEventId);
-- One row per changed setting (absent = default), so edits to different settings on different
-- devices merge instead of overwriting each other.
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- Local changes waiting to be pushed, in order. entity + recordId identify the record the mutation
-- writes, so pulled changes can tell whether a local edit is still pending.
CREATE TABLE IF NOT EXISTS outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  mutationId TEXT NOT NULL UNIQUE,
  entity TEXT NOT NULL,
  recordId TEXT NOT NULL,
  mutation TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS outbox_record ON outbox (entity, recordId);
-- Records not yet received again during a resync (ADR 0004); see sync/storage.ts.
CREATE TABLE IF NOT EXISTS sync_unconfirmed (
  key TEXT PRIMARY KEY
);
-- Records the server refused for a plan limit (#119): kept on this device only until there's room.
CREATE TABLE IF NOT EXISTS sync_held (
  entity TEXT NOT NULL,
  recordId TEXT NOT NULL,
  PRIMARY KEY (entity, recordId)
);
`

/** Tombstones are kept this long (for sync to pick up) before being purged for good. */
const TOMBSTONE_RETENTION_DAYS = 30

let db: DatabaseSync

/** Ids soft-deleted during this run whose undo window is still open. In memory on purpose: an
 *  undo window can't survive a restart, and a finished delete must stay deleted. */
const undoableTaskIds = new Set<string>()
/** Notes deleted in this run, restorable by `restoreNote` (an undo, e.g. the assistant's #230). */
const undoableNoteIds = new Set<string>()
/** Events deleted in this run, restorable by `restoreEvent`: every record the delete removed (a series
 *  takes its overrides) and the occurrence it added to its series' exdates (an override's). */
const undoableEventDeletes = new Map<string, { ids: string[]; exdate?: { seriesId: string; start: string } }>()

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
  updatedAt: string
  deletedAt: string | null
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
    order: row.order,
    updatedAt: row.updatedAt
  }
}

function getDbPath(): string {
  return join(app.getPath('userData'), 'data.sqlite')
}

let lastStamp = 0

/** Now, as an ISO timestamp, strictly later than any this process handed out before: two writes in
 *  the same millisecond must not tie, since sync keeps only a strictly newer edit (last write wins). */
function nowIso(): string {
  lastStamp = Math.max(Date.now(), lastStamp + 1)
  return new Date(lastStamp).toISOString()
}

/** SQL for an update's new updatedAt: the given now, but always after the row's current value. A record
 *  pulled from a device whose clock runs ahead can carry a later time than this clock; an edit made
 *  here must still be newer, or the server would discard it. */
const STAMP = "MAX(?, strftime('%Y-%m-%dT%H:%M:%fZ', updatedAt, '+0.001 seconds'))"

/** Runs fn inside BEGIN/COMMIT, rolling back if it throws, so a mid-operation crash can't leave partial
 *  writes. Nested calls join the outer transaction. */
export function runInTransaction<T>(fn: () => T): T {
  if (db.isTransaction) return fn()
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

/** The open database, for the sync adapter (sync/storage.ts). */
export function getDatabase(): DatabaseSync {
  return db
}

// --- remote mode: the outbox ------------------------------------------------------------------

const SYNC_ENABLED_KEY = 'sync.enabled'
/** The account this device's synced data belongs to. Kept after sign-out, with the data itself. */
const SYNC_ACCOUNT_KEY = 'sync.accountId'
/** That account's email, kept with it: an account created again with the same email (#239) gets a
 *  new id, and is told apart from someone else's account by this. */
const SYNC_ACCOUNT_EMAIL_KEY = 'sync.accountEmail'
/** Where the sync adapter keeps its pull position (sync/storage.ts). */
export const SYNC_CURSOR_KEY = 'sync.cursor'

/** Cached: checked on every write. */
let syncEnabled = false
let localChangeListener: (() => void) | null = null

/** Called after every local write that queued a mutation (the sync engine pushes soon after). */
export function setLocalChangeListener(listener: (() => void) | null): void {
  localChangeListener = listener
}

function readSyncEnabled(): boolean {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(SYNC_ENABLED_KEY) as { value: string } | undefined
  return row?.value === 'true'
}

export function isSyncEnabled(): boolean {
  return syncEnabled
}

/** The account whose data this device holds, or null if it has never synced with one. */
export function getSyncAccountId(): string | null {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(SYNC_ACCOUNT_KEY) as { value: string } | undefined
  return row?.value ?? null
}

/** The email of the account whose data this device holds, if known (devices that synced before #239
 *  didn't keep it). */
export function getSyncAccountEmail(): string | null {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(SYNC_ACCOUNT_EMAIL_KEY) as
    { value: string } | undefined
  return row?.value ?? null
}

export function setSyncAccountEmail(email: string): void {
  db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(SYNC_ACCOUNT_EMAIL_KEY, email)
}

/**
 * Starts remote mode (on sign-in). Every record on this device is queued for upload, deletions as
 * tombstones, so the account gets everything made in local mode. The server keeps whichever copy of
 * each record is newer, so this merges with what the account already has. Until it's pushed, a
 * queued record also wins locally over older pulled copies and survives a resync.
 */
export function enableSync(accountId: string, email?: string): void {
  write(() => {
    db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(SYNC_ENABLED_KEY, 'true')
    db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(SYNC_ACCOUNT_KEY, accountId)
    if (email) db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(SYNC_ACCOUNT_EMAIL_KEY, email)
    else db.prepare('DELETE FROM kv WHERE key = ?').run(SYNC_ACCOUNT_EMAIL_KEY)
    syncEnabled = true
    queue(...everyRecord())
  })
}

/** Back to local mode (on sign-out): stops queueing and forgets the sync position and pending pushes.
 *  Every record stays as it is; signing in again uploads them all (see enableSync). */
export function disableSync(): void {
  runInTransaction(() => {
    db.prepare('DELETE FROM kv WHERE key IN (?, ?, ?)').run(SYNC_ENABLED_KEY, SYNC_CURSOR_KEY, SYNC_UPLOAD_TOTAL_KEY)
    db.exec('DELETE FROM outbox')
    db.exec('DELETE FROM sync_unconfirmed')
    db.exec('DELETE FROM sync_held')
  })
  syncEnabled = false
}

/** Anything this device would lose by being emptied: records (even deleted ones), settings, or
 *  changes not yet pushed. */
export function hasLocalData(): boolean {
  return [...Object.values(RECORD_TABLES), 'settings', 'outbox'].some(
    (table) => db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get() !== undefined
  )
}

const SYNC_UPLOAD_TOTAL_KEY = 'sync.uploadTotal'

/** Size of the first upload after signing in, while it runs (kept across restarts, for progress). */
export function getUploadTotal(): number | null {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(SYNC_UPLOAD_TOTAL_KEY) as
    { value: string } | undefined
  return row ? Number(row.value) : null
}

export function setUploadTotal(total: number | null): void {
  if (total === null) db.prepare('DELETE FROM kv WHERE key = ?').run(SYNC_UPLOAD_TOTAL_KEY)
  else db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(SYNC_UPLOAD_TOTAL_KEY, String(total))
}

/** The account this device's data belonged to no longer exists: the data is this device's again
 *  (local mode, no owner), so a later sign-in can merge it into any account. */
export function releaseSyncAccount(): void {
  disableSync()
  db.prepare('DELETE FROM kv WHERE key IN (?, ?)').run(SYNC_ACCOUNT_KEY, SYNC_ACCOUNT_EMAIL_KEY)
}

/** Live records on this device (what a user would lose). */
export function countLocalRecords(): number {
  const tables = Object.values(RECORD_TABLES)
  return tables.reduce(
    (sum, table) =>
      sum + (db.prepare(`SELECT count(*) AS n FROM ${table} WHERE deletedAt IS NULL`).get() as { n: number }).n,
    0
  )
}

/**
 * Empties this device's data, settings and sync state, for starting over with an account's data
 * (take a backup first). Device-local state in kv, such as onboarding, is kept.
 */
export function resetLocalData(): void {
  runInTransaction(() => {
    for (const table of [
      'tasks',
      'projects',
      'sessions',
      'saved_filters',
      'notes',
      'events',
      'settings',
      'outbox',
      'sync_unconfirmed',
      'sync_held'
    ]) {
      db.exec(`DELETE FROM ${table}`)
    }
    db.prepare("DELETE FROM kv WHERE key LIKE 'sync.%'").run()
  })
  undoableTaskIds.clear()
  undoableNoteIds.clear()
  undoableEventDeletes.clear()
  syncEnabled = false
}

/** Record tables by synced entity. */
export const RECORD_TABLES = {
  task: 'tasks',
  project: 'projects',
  focusSession: 'sessions',
  savedFilter: 'saved_filters',
  note: 'notes',
  event: 'events'
} as const satisfies Record<DeletableSyncEntity, string>

/**
 * The server refused this record for a plan limit (#119). It stays on this device, and a resync
 * won't remove it for being missing from the server, until requeueHeld uploads it. An edit to it in
 * the meantime is pushed (and refused) like any other; deleting it here stops holding it (queue).
 */
export function holdRecord(entity: DeletableSyncEntity, id: string): void {
  if (!syncEnabled) return
  db.prepare('INSERT OR IGNORE INTO sync_held (entity, recordId) VALUES (?, ?)').run(entity, id)
}

/** Held records by entity. */
export function heldCounts(): Partial<Record<DeletableSyncEntity, number>> {
  const rows = db.prepare('SELECT entity, count(*) AS n FROM sync_held GROUP BY entity').all() as {
    entity: DeletableSyncEntity
    n: number
  }[]
  return Object.fromEntries(rows.map((r) => [r.entity, r.n]))
}

/**
 * Queues held records for upload again, oldest first, up to the room given for each entity (null for
 * all of them), and stops holding those. Returns how many were queued.
 */
export function requeueHeld(room: Partial<Record<DeletableSyncEntity, number | null>>): number {
  if (!syncEnabled) return 0
  return write(() => {
    let queued = 0
    for (const [entity, max] of Object.entries(room) as [DeletableSyncEntity, number | null][]) {
      if (max === 0) continue
      const table = RECORD_TABLES[entity]
      const rows = db
        .prepare(
          `SELECT r.* FROM sync_held h JOIN ${table} r ON r.id = h.recordId
           WHERE h.entity = ? AND r.deletedAt IS NULL ORDER BY h.rowid LIMIT ?`
        )
        .all(entity, max ?? -1) as Record<string, unknown>[]
      const mutations = recordMutations(entity, rows)
      queue(...mutations)
      const release = db.prepare('DELETE FROM sync_held WHERE entity = ? AND recordId = ?')
      for (const m of mutations) release.run(entity, mutationRecordId(m))
      queued += mutations.length
    }
    return queued
  })
}

/** Mutations that recreate these rows of one entity's table as they are now. */
function recordMutations(entity: DeletableSyncEntity, rows: Record<string, unknown>[]): SyncMutation[] {
  return rows.map((row): SyncMutation => {
    const { id, updatedAt, deletedAt } = row as { id: string; updatedAt: string; deletedAt: string | null }
    if (deletedAt) return deleteRecord(entity, id, updatedAt)
    switch (entity) {
      case 'task':
        return upsertTask(rowToTask(row as unknown as TaskRow))
      case 'project': {
        const { name, color, createdAt } = row as unknown as Project
        return { mutationId: randomUUID(), op: 'upsert', entity, data: { id, name, color, createdAt, updatedAt } }
      }
      case 'focusSession': {
        const { taskId, eventId, startedAt, durationSeconds } = row as unknown as FocusSession
        return {
          mutationId: randomUUID(),
          op: 'upsert',
          entity,
          data: { id, taskId, eventId: eventId ?? null, startedAt, durationSeconds, updatedAt }
        }
      }
      case 'savedFilter': {
        const f = row as { name: string; tags: string }
        return {
          mutationId: randomUUID(),
          op: 'upsert',
          entity,
          data: { id, name: f.name, tags: JSON.parse(f.tags), updatedAt }
        }
      }
      case 'note':
        return upsertNote(rowToNote(row as unknown as NoteRow))
      case 'event':
        return upsertEvent(rowToEvent(row as unknown as EventRow))
    }
  })
}

/** A mutation for every record, live or deleted, as of now. */
function everyRecord(): SyncMutation[] {
  const mutations: SyncMutation[] = []
  for (const [entity, table] of Object.entries(RECORD_TABLES) as [DeletableSyncEntity, string][]) {
    mutations.push(...recordMutations(entity, db.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[]))
  }
  const known = new Set<string>(SETTING_KEYS)
  for (const r of db.prepare('SELECT key, value, updatedAt FROM settings').all() as {
    key: string
    value: string
    updatedAt: string
  }[]) {
    if (!known.has(r.key)) continue
    mutations.push({
      mutationId: randomUUID(),
      op: 'upsert',
      entity: 'setting',
      data: { key: r.key, value: JSON.parse(r.value), updatedAt: r.updatedAt }
    } as SyncMutation)
  }
  return mutations
}

let queuedThisWrite = false

/** Queues mutations for sync when remote mode is on. Call inside the write's transaction. */
function queue(...mutations: SyncMutation[]): void {
  if (mutations.length === 0 || !syncEnabled) return
  const insert = db.prepare('INSERT INTO outbox (mutationId, entity, recordId, mutation) VALUES (?, ?, ?, ?)')
  // A held record deleted here needs no room any more.
  const release = db.prepare('DELETE FROM sync_held WHERE entity = ? AND recordId = ?')
  for (const m of mutations) {
    insert.run(m.mutationId, m.entity, mutationRecordId(m), JSON.stringify(m))
    if (m.op === 'delete') release.run(m.entity, m.id)
  }
  queuedThisWrite = true
}

/** Runs a write in a transaction and tells the sync engine if it queued anything. */
function write<T>(fn: () => T): T {
  queuedThisWrite = false
  const result = runInTransaction(fn)
  if (queuedThisWrite) {
    queuedThisWrite = false
    // The write is committed: a failing listener must not make it look like it failed (and be retried).
    try {
      localChangeListener?.()
    } catch (err) {
      log.error('Sync change listener failed', err)
    }
  }
  return result
}

const upsertTask = (task: Task): SyncMutation => ({
  mutationId: randomUUID(),
  op: 'upsert',
  entity: 'task',
  data: task
})
const deleteRecord = (entity: DeletableSyncEntity, id: string, updatedAt: string): SyncMutation => ({
  mutationId: randomUUID(),
  op: 'delete',
  entity,
  id,
  updatedAt
})

/** Replaces `table` with a copy in the latest shape: creates it under a temporary name, copies rows
 *  with `select` (which must yield the new table's columns in order), then swaps it in. */
function rebuildTable(table: string, create: (name: string) => string, select: string): void {
  const temp = `${table}_rebuild`
  db.exec(create(temp))
  db.exec(`INSERT INTO ${temp} ${select}`)
  db.exec(`DROP TABLE ${table}`)
  db.exec(`ALTER TABLE ${temp} RENAME TO ${table}`)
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
  },
  {
    // #100: sync-ready shape. Tasks, projects and sessions gain updatedAt (seeded from createdAt /
    // startedAt) and a deletedAt tombstone; the tasks `deleted` flag goes away. Rows still flagged
    // deleted were mid-undo when the app last quit - startup used to purge those, so they aren't
    // carried over. Saved filters and settings move out of their kv JSON blobs into tables with
    // per-row timestamps; only settings that differ from the defaults are kept.
    version: 4,
    migrate: () => {
      const now = nowIso()
      rebuildTable(
        'tasks',
        tasksTable,
        `SELECT id, title, notes, dueDate, completed, createdAt, completedAt, estimatedPomodoros,
                completedPomodoros, priority, subtasks, recurrence, projectId, tags, "order",
                createdAt, NULL
         FROM tasks WHERE deleted = 0`
      )
      rebuildTable('projects', projectsTable, 'SELECT id, name, color, createdAt, createdAt, NULL FROM projects')
      rebuildTable(
        'sessions',
        sessionsTable,
        'SELECT id, taskId, startedAt, durationSeconds, startedAt, NULL, NULL FROM sessions'
      )

      const readKv = (key: string): unknown => {
        const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined
        if (!row) return undefined
        try {
          return JSON.parse(row.value)
        } catch {
          log.warn(`Dropping unreadable kv entry "${key}" during migration`)
          return undefined
        }
      }

      const filters = readKv('savedFilters')
      if (Array.isArray(filters)) {
        const insert = db.prepare(
          'INSERT OR IGNORE INTO saved_filters (id, name, tags, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)'
        )
        for (const f of filters as Partial<SavedFilter>[]) {
          if (typeof f.id !== 'string' || typeof f.name !== 'string' || !Array.isArray(f.tags)) continue
          insert.run(f.id, f.name, JSON.stringify(f.tags), now, now)
        }
      }

      const settings = readKv('settings')
      if (settings && typeof settings === 'object') writeChangedSettings(settings as Partial<Settings>, now)

      db.prepare("DELETE FROM kv WHERE key IN ('savedFilters', 'settings')").run()
    }
  },
  {
    // Focus sessions remember the calendar event they were time-blocked for (#145). Version 4 above
    // already builds the table in this shape, so only databases that were at 4 need the column.
    version: 5,
    migrate: () => {
      const columns = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[]
      if (!columns.some((c) => c.name === 'eventId')) db.exec('ALTER TABLE sessions ADD COLUMN eventId TEXT')
    }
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
    const now = nowIso()

    runInTransaction(() => {
      const insertTask = db.prepare(
        `INSERT INTO tasks (id, title, notes, dueDate, completed, createdAt, completedAt, estimatedPomodoros, completedPomodoros, priority, subtasks, recurrence, projectId, tags, "order", updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
          t.order ?? Date.now(),
          t.createdAt ?? now
        )
      }

      const insertProject = db.prepare(
        'INSERT INTO projects (id, name, color, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)'
      )
      for (const p of legacy.projects ?? []) insertProject.run(p.id, p.name, p.color, p.createdAt, p.createdAt)

      const insertSession = db.prepare(
        'INSERT INTO sessions (id, taskId, startedAt, durationSeconds, updatedAt) VALUES (?, ?, ?, ?, ?)'
      )
      for (const s of legacy.sessions ?? []) {
        insertSession.run(s.id, s.taskId, s.startedAt, s.durationSeconds, s.startedAt)
      }

      if (legacy.settings) writeChangedSettings(legacy.settings, now)
    })
  } catch (err) {
    log.error('Failed to migrate legacy db.json into SQLite', err)
  }
}

/** Hard-deletes tombstones older than the retention window. */
function purgeExpiredTombstones(): void {
  const cutoff = new Date(Date.now() - TOMBSTONE_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString()
  for (const table of Object.values(RECORD_TABLES)) {
    db.prepare(`DELETE FROM ${table} WHERE deletedAt IS NOT NULL AND deletedAt < ?`).run(cutoff)
  }
}

export async function initDb(): Promise<void> {
  const dbPath = getDbPath()
  const isNewDb = !existsSync(dbPath)

  undoableTaskIds.clear()
  undoableNoteIds.clear()
  undoableEventDeletes.clear()
  lastStamp = 0
  db = new DatabaseSync(dbPath)
  db.exec(SCHEMA)
  runMigrations(isNewDb)
  syncEnabled = readSyncEnabled()
  purgeExpiredTombstones()

  if (isNewDb) migrateFromLegacyJson()
}

export function getTasks(): Task[] {
  const rows = db.prepare('SELECT * FROM tasks WHERE deletedAt IS NULL').all() as unknown as TaskRow[]
  return rows.map(rowToTask)
}

function getTaskRow(id: string): TaskRow | undefined {
  return db.prepare('SELECT * FROM tasks WHERE id = ? AND deletedAt IS NULL').get(id) as unknown as TaskRow | undefined
}

function insertTaskRow(input: NewTask): Task {
  const now = nowIso()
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
    order: Date.now(),
    updatedAt: now
  }
  db.prepare(
    `INSERT INTO tasks (id, title, notes, dueDate, completed, createdAt, completedAt, estimatedPomodoros, completedPomodoros, priority, subtasks, recurrence, projectId, tags, "order", updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
    task.order,
    task.updatedAt
  )
  queue(upsertTask(task))
  return task
}

export async function createTask(input: NewTask): Promise<Task> {
  return write(() => insertTaskRow(input))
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
  if (!getTaskRow(id)) return null

  return write(() => {
    db.prepare(`UPDATE tasks SET completed = 1, completedAt = ?, updatedAt = ${STAMP} WHERE id = ?`).run(
      completedAt,
      nowIso(),
      id
    )
    const completedTask = rowToTask(getTaskRow(id)!)
    queue(upsertTask(completedTask))
    const nextTask = insertTaskRow(nextOccurrence)
    return { completedTask, nextTask }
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
  if (!getTaskRow(id)) return null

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

  return write(() => {
    if (sets.length > 0) {
      sets.push(`updatedAt = ${STAMP}`)
      values.push(nowIso(), id)
      db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...(values as (string | number | null)[]))
    }
    const task = rowToTask(getTaskRow(id)!)
    if (sets.length > 0) queue(upsertTask(task))
    return task
  })
}

/** Deletes a task (as a tombstone) while keeping it restorable by `restoreTask` for the rest of this
 *  run - same id, same completedPomodoros, and any FocusSession rows that reference it stay valid. */
export async function softDeleteTask(id: string): Promise<void> {
  const now = nowIso()
  write(() => {
    const deleted = db
      .prepare(
        `UPDATE tasks SET deletedAt = ?, updatedAt = ${STAMP} WHERE id = ? AND deletedAt IS NULL RETURNING updatedAt`
      )
      .get(now, now, id) as { updatedAt: string } | undefined
    if (deleted) {
      undoableTaskIds.add(id)
      queue(deleteRecord('task', id, deleted.updatedAt))
    }
  })
}

/** Reverses `softDeleteTask` while its undo window is open. Returns the restored task, or null if
 *  the task doesn't exist or its delete is final. */
export async function restoreTask(id: string): Promise<Task | null> {
  if (!undoableTaskIds.delete(id)) return null
  return write(() => {
    db.prepare(`UPDATE tasks SET deletedAt = NULL, updatedAt = ${STAMP} WHERE id = ?`).run(nowIso(), id)
    const row = getTaskRow(id)
    if (!row) return null
    const task = rowToTask(row)
    // A newer write than the delete, so it brings the task back everywhere.
    queue(upsertTask(task))
    return task
  })
}

/** Makes a delete final: closes any open undo window and leaves the task as a tombstone. Used for
 *  non-undoable deletes and once a soft delete's undo window has passed. */
export async function deleteTask(id: string): Promise<void> {
  undoableTaskIds.delete(id)
  const now = nowIso()
  write(() => {
    const deleted = db
      .prepare(
        `UPDATE tasks SET deletedAt = ?, updatedAt = ${STAMP} WHERE id = ? AND deletedAt IS NULL RETURNING updatedAt`
      )
      .get(now, now, id) as { updatedAt: string } | undefined
    if (deleted) queue(deleteRecord('task', id, deleted.updatedAt))
  })
}

export async function incrementCompletedPomodoro(id: string): Promise<Task | null> {
  return write(() => {
    db.prepare(
      `UPDATE tasks SET completedPomodoros = completedPomodoros + 1, updatedAt = ${STAMP} WHERE id = ? AND deletedAt IS NULL`
    ).run(nowIso(), id)
    const row = getTaskRow(id)
    if (!row) return null
    const task = rowToTask(row)
    queue(upsertTask(task))
    return task
  })
}

type SettingKey = keyof Settings
const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as SettingKey[]

/** Stores each known setting that differs from its current stored value (or, if absent, from the
 *  default), stamping only those rows. Unknown keys are ignored; a setting set back to its default
 *  is kept as an explicit row so the change syncs. */
function writeChangedSettings(input: Partial<Settings>, now: string): void {
  const stored = readStoredSettings()
  const upsert = db.prepare(
    `INSERT INTO settings (key, value, updatedAt) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value,
       updatedAt = MAX(excluded.updatedAt, strftime('%Y-%m-%dT%H:%M:%fZ', settings.updatedAt, '+0.001 seconds'))
     RETURNING updatedAt`
  )
  for (const key of SETTING_KEYS) {
    if (input[key] === undefined) continue
    const current = key in stored ? stored[key] : DEFAULT_SETTINGS[key]
    if (JSON.stringify(input[key]) === JSON.stringify(current)) continue
    const { updatedAt } = upsert.get(key, JSON.stringify(input[key]), now) as { updatedAt: string }
    queue({
      mutationId: randomUUID(),
      op: 'upsert',
      entity: 'setting',
      data: { key, value: input[key], updatedAt }
    } as SyncMutation)
  }
}

function readStoredSettings(): Partial<Settings> {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]
  const known = new Set<string>(SETTING_KEYS)
  return Object.fromEntries(rows.filter((r) => known.has(r.key)).map((r) => [r.key, JSON.parse(r.value)]))
}

/** Stored settings over the defaults - new settings pick up their default, and keys no longer part
 *  of Settings are ignored. */
export function getSettings(): Settings {
  return { ...DEFAULT_SETTINGS, ...readStoredSettings() }
}

export async function saveSettings(settings: Settings): Promise<Settings> {
  write(() => writeChangedSettings(settings, nowIso()))
  return getSettings()
}

export function getSessions(): FocusSession[] {
  return db
    .prepare('SELECT id, taskId, eventId, startedAt, durationSeconds, updatedAt FROM sessions WHERE deletedAt IS NULL')
    .all() as unknown as FocusSession[]
}

export async function addFocusSession(input: Omit<FocusSession, 'id' | 'updatedAt'>): Promise<FocusSession> {
  const eventId = input.eventId ?? null
  const session: FocusSession = { id: randomUUID(), ...input, eventId, updatedAt: nowIso() }
  write(() => {
    db.prepare(
      'INSERT INTO sessions (id, taskId, eventId, startedAt, durationSeconds, updatedAt) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(session.id, session.taskId, eventId, session.startedAt, session.durationSeconds, session.updatedAt)
    queue({ mutationId: randomUUID(), op: 'upsert', entity: 'focusSession', data: session })
  })
  return session
}

export function getProjects(): Project[] {
  return db
    .prepare('SELECT id, name, color, createdAt, updatedAt FROM projects WHERE deletedAt IS NULL')
    .all() as unknown as Project[]
}

export async function createProject(input: NewProject): Promise<Project> {
  const now = nowIso()
  const project: Project = { id: randomUUID(), name: input.name, color: input.color, createdAt: now, updatedAt: now }
  write(() => {
    db.prepare('INSERT INTO projects (id, name, color, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)').run(
      project.id,
      project.name,
      project.color,
      project.createdAt,
      project.updatedAt
    )
    queue({ mutationId: randomUUID(), op: 'upsert', entity: 'project', data: project })
  })
  return project
}

/** Tombstones the project and unlinks every task and event (including deleted ones) that referenced it. */
export async function deleteProject(id: string): Promise<void> {
  const now = nowIso()
  write(() => {
    const deleted = db
      .prepare(
        `UPDATE projects SET deletedAt = ?, updatedAt = ${STAMP} WHERE id = ? AND deletedAt IS NULL RETURNING updatedAt`
      )
      .get(now, now, id) as { updatedAt: string } | undefined
    if (deleted) queue(deleteRecord('project', id, deleted.updatedAt))
    const unlinked = db
      .prepare(`UPDATE tasks SET projectId = NULL, updatedAt = ${STAMP} WHERE projectId = ? RETURNING *`)
      .all(now, id) as unknown as TaskRow[]
    // Only live tasks are pushed: an upsert of a deleted one would bring it back.
    queue(...unlinked.filter((row) => !row.deletedAt).map((row) => upsertTask(rowToTask(row))))
    const unlinkedEvents = db
      .prepare(`UPDATE events SET projectId = NULL, updatedAt = ${STAMP} WHERE projectId = ? RETURNING *`)
      .all(now, id) as unknown as EventRow[]
    queue(...unlinkedEvents.filter((row) => !row.deletedAt).map((row) => upsertEvent(rowToEvent(row))))
  })
}

export function getSavedFilters(): SavedFilter[] {
  const rows = db
    .prepare('SELECT id, name, tags, updatedAt FROM saved_filters WHERE deletedAt IS NULL ORDER BY rowid')
    .all() as { id: string; name: string; tags: string; updatedAt: string }[]
  return rows.map((r) => ({ id: r.id, name: r.name, tags: JSON.parse(r.tags), updatedAt: r.updatedAt }))
}

export async function createSavedFilter(input: NewSavedFilter): Promise<SavedFilter> {
  const now = nowIso()
  const filter: SavedFilter = { id: randomUUID(), name: input.name, tags: input.tags, updatedAt: now }
  write(() => {
    db.prepare('INSERT INTO saved_filters (id, name, tags, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)').run(
      filter.id,
      filter.name,
      JSON.stringify(filter.tags),
      now,
      now
    )
    queue({ mutationId: randomUUID(), op: 'upsert', entity: 'savedFilter', data: filter })
  })
  return filter
}

export async function deleteSavedFilter(id: string): Promise<void> {
  const now = nowIso()
  write(() => {
    const deleted = db
      .prepare(
        `UPDATE saved_filters SET deletedAt = ?, updatedAt = ${STAMP} WHERE id = ? AND deletedAt IS NULL RETURNING updatedAt`
      )
      .get(now, now, id) as { updatedAt: string } | undefined
    if (deleted) queue(deleteRecord('savedFilter', id, deleted.updatedAt))
  })
}

interface NoteRow {
  id: string
  kind: string
  title: string
  body: string
  color: string | null
  pinned: number
  taskId: string | null
  eventId: string | null
  order: number
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

function rowToNote(row: NoteRow): Note {
  return {
    id: row.id,
    kind: row.kind === 'sticky' ? 'sticky' : 'note',
    title: row.title,
    body: row.body,
    color: row.color,
    pinned: row.pinned === 1,
    taskId: row.taskId,
    eventId: row.eventId,
    order: row.order,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }
}

/** The fields an edit may change. */
const NOTE_FIELDS = ['kind', 'title', 'body', 'color', 'pinned', 'taskId', 'eventId', 'order'] as const

const upsertNote = (note: Note): SyncMutation => ({
  mutationId: randomUUID(),
  op: 'upsert',
  entity: 'note',
  data: note
})

/** Live notes and sticky notes, in their manual order. */
export function getNotes(): Note[] {
  const rows = db
    // Ties broken by id, as on the web, so every device shows the same order.
    .prepare('SELECT * FROM notes WHERE deletedAt IS NULL ORDER BY "order", id')
    .all() as unknown as NoteRow[]
  return rows.map(rowToNote)
}

/** One live note, or null. */
export function getNote(id: string): Note | null {
  const row = db.prepare('SELECT * FROM notes WHERE id = ? AND deletedAt IS NULL').get(id) as NoteRow | undefined
  return row ? rowToNote(row) : null
}

export async function createNote(input: NewNote): Promise<Note> {
  const now = nowIso()
  const note: Note = {
    id: randomUUID(),
    kind: input.kind,
    title: input.title,
    body: input.body,
    color: input.color ?? null,
    pinned: input.pinned ?? false,
    taskId: input.taskId ?? null,
    eventId: input.eventId ?? null,
    // Newest last unless placed.
    order: input.order ?? Date.parse(now),
    createdAt: now,
    updatedAt: now
  }
  write(() => {
    db.prepare(
      `INSERT INTO notes (id, kind, title, body, color, pinned, taskId, eventId, "order", createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      note.id,
      note.kind,
      note.title,
      note.body,
      note.color,
      note.pinned ? 1 : 0,
      note.taskId,
      note.eventId,
      note.order,
      note.createdAt,
      note.updatedAt
    )
    queue(upsertNote(note))
  })
  return note
}

/** Applies a partial edit; null if the note doesn't exist (or was deleted). An edit that changes
 *  nothing writes nothing: a newer stamp on an unchanged copy could undo another device's edit. */
export async function updateNote(id: string, updates: NoteUpdate): Promise<Note | null> {
  const now = nowIso()
  return write(() => {
    const row = db.prepare('SELECT * FROM notes WHERE id = ? AND deletedAt IS NULL').get(id) as NoteRow | undefined
    if (!row) return null
    const current = rowToNote(row)
    const next = { ...current, ...updates }
    if (NOTE_FIELDS.every((key) => next[key] === current[key])) return current
    const updated = db
      .prepare(
        `UPDATE notes SET kind = ?, title = ?, body = ?, color = ?, pinned = ?, taskId = ?, eventId = ?, "order" = ?,
           updatedAt = ${STAMP} WHERE id = ? RETURNING *`
      )
      .get(
        next.kind,
        next.title,
        next.body,
        next.color,
        next.pinned ? 1 : 0,
        next.taskId,
        next.eventId,
        next.order,
        now,
        id
      ) as unknown as NoteRow
    const note = rowToNote(updated)
    queue(upsertNote(note))
    return note
  })
}

export async function deleteNote(id: string): Promise<void> {
  const now = nowIso()
  write(() => {
    const deleted = db
      .prepare(
        `UPDATE notes SET deletedAt = ?, updatedAt = ${STAMP} WHERE id = ? AND deletedAt IS NULL RETURNING updatedAt`
      )
      .get(now, now, id) as { updatedAt: string } | undefined
    if (deleted) {
      undoableNoteIds.add(id)
      queue(deleteRecord('note', id, deleted.updatedAt))
    }
  })
}

/** Brings back a note deleted in this run (null if it wasn't, or doesn't exist). A newer write than
 *  the delete, so it comes back everywhere. */
export async function restoreNote(id: string): Promise<Note | null> {
  if (!undoableNoteIds.delete(id)) return null
  return write(() => {
    const row = db
      .prepare(`UPDATE notes SET deletedAt = NULL, updatedAt = ${STAMP} WHERE id = ? RETURNING *`)
      .get(nowIso(), id) as NoteRow | undefined
    if (!row) return null
    const note = rowToNote(row)
    queue(upsertNote(note))
    return note
  })
}

interface EventRow {
  id: string
  title: string
  notes: string
  allDay: number
  start: string
  end: string
  timeZone: string
  rrule: string | null
  exdates: string
  recurringEventId: string | null
  originalStart: string | null
  reminders: string
  color: string | null
  projectId: string | null
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

function rowToEvent(row: EventRow): CalendarEvent {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    allDay: row.allDay === 1,
    start: row.start,
    end: row.end,
    timeZone: row.timeZone,
    rrule: row.rrule,
    exdates: JSON.parse(row.exdates) as string[],
    recurringEventId: row.recurringEventId,
    originalStart: row.originalStart,
    reminders: JSON.parse(row.reminders) as number[],
    color: row.color,
    projectId: row.projectId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }
}

/** An event's fields as column values, in EVENT_FIELDS order (for INSERT and UPDATE alike). */
export function eventColumns(e: CalendarEvent): (string | number | null)[] {
  return EVENT_FIELDS.map((key) => {
    const value = e[key]
    if (typeof value === 'boolean') return value ? 1 : 0
    if (Array.isArray(value)) return JSON.stringify(value)
    return value
  })
}

/** The columns for EVENT_FIELDS, in the same order ("end" is a keyword in SQL). */
export const EVENT_COLUMN_NAMES = EVENT_FIELDS.map((key) => (key === 'end' ? '"end"' : key)).join(', ')

const upsertEvent = (event: CalendarEvent): SyncMutation => ({
  mutationId: randomUUID(),
  op: 'upsert',
  entity: 'event',
  data: event
})

/** The event, or an error saying which rule it breaks (IPC input is checked again here as a whole). */
function checkedEvent(event: CalendarEvent): CalendarEvent {
  return eventSchema.parse(event)
}

/** Live events: series, one-off events and overrides alike (expanding repeats is the calendar's job). */
export function getEvents(): CalendarEvent[] {
  const rows = db
    .prepare('SELECT * FROM events WHERE deletedAt IS NULL ORDER BY start, id')
    .all() as unknown as EventRow[]
  return rows.map(rowToEvent)
}

export function getEvent(id: string): CalendarEvent | null {
  const row = db.prepare('SELECT * FROM events WHERE id = ? AND deletedAt IS NULL').get(id) as EventRow | undefined
  return row ? rowToEvent(row) : null
}

export async function createEvent(input: NewEvent): Promise<CalendarEvent> {
  const event = checkedEvent(eventFromNew(input, randomUUID(), nowIso()))
  write(() => {
    db.prepare(
      `INSERT INTO events (id, ${EVENT_COLUMN_NAMES}, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(event.id, ...eventColumns(event), event.createdAt, event.updatedAt)
    queue(upsertEvent(event))
  })
  return event
}

/** Applies an edit, which must leave a valid event; null if it isn't there. An edit that changes
 *  nothing writes nothing (a newer stamp on an unchanged copy could undo another device's edit). */
export async function updateEvent(id: string, updates: EventUpdate): Promise<CalendarEvent | null> {
  const now = nowIso()
  return write(() => {
    const row = db.prepare('SELECT * FROM events WHERE id = ? AND deletedAt IS NULL').get(id) as EventRow | undefined
    if (!row) return null
    const current = rowToEvent(row)
    // Only fields the edit gives a value: one sent as undefined leaves the field as it is.
    const given = Object.fromEntries(Object.entries(updates).filter(([, v]) => v !== undefined))
    const next = checkedEvent({ ...current, ...given })
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
    if (EVENT_FIELDS.every((key) => same(next[key], current[key]))) return current
    const set = EVENT_COLUMN_NAMES.split(', ')
      .map((c) => `${c} = ?`)
      .join(', ')
    const updated = db
      .prepare(`UPDATE events SET ${set}, updatedAt = ${STAMP} WHERE id = ? RETURNING *`)
      .get(...eventColumns(next), now, id) as unknown as EventRow
    const event = rowToEvent(updated)
    queue(upsertEvent(event))
    return event
  })
}

/**
 * Deletes an event. A series takes its overrides with it (even ones that arrived after the series was
 * deleted elsewhere). Deleting an override removes that occurrence from its series (in exdates), so
 * the original occurrence doesn't come back.
 */
export async function deleteEvent(id: string): Promise<void> {
  const now = nowIso()
  write(() => {
    const row = db.prepare('SELECT * FROM events WHERE id = ? AND deletedAt IS NULL').get(id) as EventRow | undefined
    const deleted = db
      .prepare(
        `UPDATE events SET deletedAt = ?, updatedAt = ${STAMP}
         WHERE (id = ? OR recurringEventId = ?) AND deletedAt IS NULL RETURNING id, updatedAt`
      )
      .all(now, now, id, id) as { id: string; updatedAt: string }[]
    queue(...deleted.map((d) => deleteRecord('event', d.id, d.updatedAt)))
    if (deleted.length > 0) undoableEventDeletes.set(id, { ids: deleted.map((d) => d.id) })
    const override = row ? rowToEvent(row) : null
    if (!override?.recurringEventId || !override.originalStart) return
    const seriesRow = db
      .prepare('SELECT * FROM events WHERE id = ? AND deletedAt IS NULL')
      .get(override.recurringEventId) as EventRow | undefined
    if (!seriesRow) return
    const series = rowToEvent(seriesRow)
    if (series.exdates.includes(override.originalStart)) return
    const exdates = [...series.exdates, override.originalStart]
    const updated = db
      .prepare(`UPDATE events SET exdates = ?, updatedAt = ${STAMP} WHERE id = ? RETURNING *`)
      .get(JSON.stringify(exdates), now, series.id) as unknown as EventRow
    queue(upsertEvent(rowToEvent(updated)))
    const undo = undoableEventDeletes.get(id)
    if (undo) undo.exdate = { seriesId: series.id, start: override.originalStart }
  })
}

/** Brings back an event deleted in this run, as it was: its overrides, and its occurrence in its
 *  series. Null if it wasn't deleted in this run. */
export async function restoreEvent(id: string): Promise<CalendarEvent | null> {
  const undo = undoableEventDeletes.get(id)
  if (!undo) return null
  undoableEventDeletes.delete(id)
  return write(() => {
    const now = nowIso()
    let restored: CalendarEvent | null = null
    for (const recordId of undo.ids) {
      const row = db
        .prepare(`UPDATE events SET deletedAt = NULL, updatedAt = ${STAMP} WHERE id = ? RETURNING *`)
        .get(now, recordId) as EventRow | undefined
      if (!row) continue
      const event = rowToEvent(row)
      queue(upsertEvent(event))
      if (recordId === id) restored = event
    }
    if (undo.exdate) {
      const seriesRow = db
        .prepare('SELECT * FROM events WHERE id = ? AND deletedAt IS NULL')
        .get(undo.exdate.seriesId) as EventRow | undefined
      const series = seriesRow ? rowToEvent(seriesRow) : null
      if (series?.exdates.includes(undo.exdate.start)) {
        const exdates = series.exdates.filter((d) => d !== undo.exdate!.start)
        const updated = db
          .prepare(`UPDATE events SET exdates = ?, updatedAt = ${STAMP} WHERE id = ? RETURNING *`)
          .get(JSON.stringify(exdates), now, series.id) as unknown as EventRow
        queue(upsertEvent(rowToEvent(updated)))
      }
    }
    return restored
  })
}

/** A device-local value (never synced), or null. */
export function getKvValue(key: string): string | null {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined
  return row?.value ?? null
}

export function setKvValue(key: string, value: string): void {
  db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(key, value)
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

// The tables every Ekagram database has had since the first SQLite release. Newer tables are
// deliberately not required: restoring a backup relaunches the app, and initDb migrates it forward.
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

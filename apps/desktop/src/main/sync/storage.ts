import type { SyncChange, SyncEntity, SyncMutation } from '@ekagram/contract'
import type { SyncStorage } from '@ekagram/sync-client'
import { getDatabase, runInTransaction } from '../db'

// The desktop's SyncStorage (ADR 0004, packages/sync-client): the outbox table that db.ts fills on
// every local write, the cursor in kv, and pulled changes written straight into the record tables,
// in one SQLite transaction with the cursor. Writes made here are never queued (they came from the
// server).

const CURSOR_KEY = 'sync.cursor'

/** Record tables by entity; settings are handled separately (one row per key). */
const TABLES = {
  task: 'tasks',
  project: 'projects',
  focusSession: 'sessions',
  savedFilter: 'saved_filters'
} as const satisfies Record<Exclude<SyncEntity, 'setting'>, string>

const key = (entity: SyncEntity, id: string) => `${entity}:${id}`
const newer = (a: string, b: string) => Date.parse(a) > Date.parse(b)

function writeRecord(change: SyncChange & { deleted: false }) {
  const db = getDatabase()
  switch (change.entity) {
    case 'task': {
      const t = change.data!
      db.prepare(
        `INSERT OR REPLACE INTO tasks (id, title, notes, dueDate, completed, createdAt, completedAt, estimatedPomodoros,
           completedPomodoros, priority, subtasks, recurrence, projectId, tags, "order", updatedAt, deletedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
      ).run(
        t.id,
        t.title,
        t.notes ?? null,
        t.dueDate,
        t.completed ? 1 : 0,
        t.createdAt,
        t.completedAt,
        t.estimatedPomodoros,
        t.completedPomodoros,
        t.priority ? 1 : 0,
        JSON.stringify(t.subtasks),
        t.recurrence ? JSON.stringify(t.recurrence) : null,
        t.projectId,
        JSON.stringify(t.tags),
        t.order,
        t.updatedAt
      )
      return
    }
    case 'project': {
      const p = change.data!
      db.prepare(
        'INSERT OR REPLACE INTO projects (id, name, color, createdAt, updatedAt, deletedAt) VALUES (?, ?, ?, ?, ?, NULL)'
      ).run(p.id, p.name, p.color, p.createdAt, p.updatedAt)
      return
    }
    case 'focusSession': {
      const s = change.data!
      db.prepare(
        'INSERT OR REPLACE INTO sessions (id, taskId, startedAt, durationSeconds, updatedAt, deletedAt) VALUES (?, ?, ?, ?, ?, NULL)'
      ).run(s.id, s.taskId, s.startedAt, s.durationSeconds, s.updatedAt)
      return
    }
    case 'savedFilter': {
      const f = change.data!
      // Filters have no creation time in the contract: keep the local one when there is one.
      db.prepare(
        `INSERT INTO saved_filters (id, name, tags, createdAt, updatedAt, deletedAt) VALUES (?, ?, ?, ?, ?, NULL)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, tags = excluded.tags, updatedAt = excluded.updatedAt, deletedAt = NULL`
      ).run(f.id, f.name, JSON.stringify(f.tags), f.updatedAt, f.updatedAt)
      return
    }
    case 'setting': {
      const s = change.data!
      db.prepare('INSERT OR REPLACE INTO settings (key, value, updatedAt) VALUES (?, ?, ?)').run(
        s.key,
        JSON.stringify(s.value),
        s.updatedAt
      )
    }
  }
}

function localUpdatedAt(change: SyncChange): string | undefined {
  const db = getDatabase()
  const row =
    change.entity === 'setting'
      ? db.prepare('SELECT updatedAt FROM settings WHERE key = ?').get(change.id)
      : db.prepare(`SELECT updatedAt FROM ${TABLES[change.entity]} WHERE id = ?`).get(change.id)
  return (row as { updatedAt: string } | undefined)?.updatedAt
}

const isQueued = (entity: SyncEntity, id: string) =>
  getDatabase().prepare('SELECT 1 FROM outbox WHERE entity = ? AND recordId = ? LIMIT 1').get(entity, id) !== undefined

function applyChange(change: SyncChange, now: string) {
  const db = getDatabase()
  db.prepare('DELETE FROM sync_unconfirmed WHERE key = ?').run(key(change.entity, change.id))
  // A local edit still waiting to be pushed, and written later, wins (the server will agree).
  const local = localUpdatedAt(change)
  if (local && isQueued(change.entity, change.id) && newer(local, change.updatedAt)) return

  if (!change.deleted) {
    writeRecord(change as SyncChange & { deleted: false })
    return
  }
  if (change.entity === 'setting') return // settings are never deleted
  // deletedAt is when this device learned of it: local tombstones are purged 30 days after that.
  db.prepare(`UPDATE ${TABLES[change.entity]} SET deletedAt = ?, updatedAt = ? WHERE id = ?`).run(
    now,
    change.updatedAt,
    change.id
  )
}

/** Deletes records a resync didn't confirm, unless a local change to them is still queued. */
function completeReset() {
  const db = getDatabase()
  const keys = (db.prepare('SELECT key FROM sync_unconfirmed').all() as { key: string }[]).map((r) => r.key)
  for (const k of keys) {
    const split = k.indexOf(':')
    const entity = k.slice(0, split) as SyncEntity
    const id = k.slice(split + 1)
    if (isQueued(entity, id)) continue
    if (entity === 'setting') db.prepare('DELETE FROM settings WHERE key = ?').run(id)
    else db.prepare(`DELETE FROM ${TABLES[entity]} WHERE id = ?`).run(id)
  }
  db.exec('DELETE FROM sync_unconfirmed')
}

export function createSqliteSyncStorage(onRemoteChanges: () => void): SyncStorage {
  return {
    async getCursor() {
      const row = getDatabase().prepare('SELECT value FROM kv WHERE key = ?').get(CURSOR_KEY) as
        { value: string } | undefined
      return row?.value ?? '0'
    },

    async peekOutbox(limit) {
      const rows = getDatabase().prepare('SELECT mutation FROM outbox ORDER BY seq LIMIT ?').all(limit) as {
        mutation: string
      }[]
      return rows.map((r) => JSON.parse(r.mutation) as SyncMutation)
    },

    async outboxSize() {
      return (getDatabase().prepare('SELECT count(*) AS n FROM outbox').get() as { n: number }).n
    },

    async removeFromOutbox(mutationIds) {
      const remove = getDatabase().prepare('DELETE FROM outbox WHERE mutationId = ?')
      runInTransaction(() => {
        for (const id of mutationIds) remove.run(id)
      })
    },

    async applyChanges(changes, cursor, options = {}) {
      const now = new Date().toISOString()
      runInTransaction(() => {
        for (const change of changes) applyChange(change, now)
        if (options.completeReset) completeReset()
        if (cursor !== undefined) {
          getDatabase().prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(CURSOR_KEY, cursor)
        }
      })
      if (changes.length > 0 || options.completeReset) onRemoteChanges()
    },

    async beginReset() {
      runInTransaction(() => {
        const db = getDatabase()
        db.exec('DELETE FROM sync_unconfirmed')
        const insert = db.prepare('INSERT OR IGNORE INTO sync_unconfirmed (key) VALUES (?)')
        for (const [entity, table] of Object.entries(TABLES)) {
          for (const { id } of db.prepare(`SELECT id FROM ${table}`).all() as { id: string }[]) {
            insert.run(key(entity as SyncEntity, id))
          }
        }
        for (const { key: k } of db.prepare('SELECT key FROM settings').all() as { key: string }[]) {
          insert.run(key('setting', k))
        }
      })
    }
  }
}

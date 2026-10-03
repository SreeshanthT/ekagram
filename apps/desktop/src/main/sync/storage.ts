import type { SyncChange, SyncEntity, SyncMutation } from '@ekagram/contract'
import { recordKey, type SyncStorage } from '@ekagram/sync-client'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { RECORD_TABLES, SYNC_CURSOR_KEY, getDatabase, isSyncEnabled, runInTransaction } from '../db'

// The desktop's SyncStorage (ADR 0004, packages/sync-client): the outbox table that db.ts fills on
// every local write, the cursor in kv, and pulled changes written straight into the record tables,
// in one SQLite transaction with the cursor. Writes made here are never queued (they came from the
// server). Once sync is switched off (sign-out), late calls from an engine still finishing are
// ignored, so they can't write a cursor or records back.

/** Record tables by entity; settings are handled separately (one row per key). */
const TABLES = RECORD_TABLES

const newer = (a: string, b: string) => Date.parse(a) > Date.parse(b)

/** Statements for one applyChanges call, prepared once rather than per change. */
function statements(db: DatabaseSync) {
  const updatedAt = Object.fromEntries(
    Object.entries(TABLES).map(([entity, table]) => [entity, db.prepare(`SELECT updatedAt FROM ${table} WHERE id = ?`)])
  ) as Record<keyof typeof TABLES, StatementSync>
  const tombstone = Object.fromEntries(
    Object.entries(TABLES).map(([entity, table]) => [
      entity,
      db.prepare(`UPDATE ${table} SET deletedAt = ?, updatedAt = ? WHERE id = ?`)
    ])
  ) as Record<keyof typeof TABLES, StatementSync>
  return {
    updatedAt,
    tombstone,
    settingUpdatedAt: db.prepare('SELECT updatedAt FROM settings WHERE key = ?'),
    queued: db.prepare('SELECT 1 FROM outbox WHERE entity = ? AND recordId = ? LIMIT 1'),
    confirm: db.prepare('DELETE FROM sync_unconfirmed WHERE key = ?'),
    // The server has the record now (an upload went through after all): no longer held back.
    unhold: db.prepare('DELETE FROM sync_held WHERE entity = ? AND recordId = ?'),
    held: db.prepare('SELECT 1 FROM sync_held WHERE entity = ? AND recordId = ?'),
    task: db.prepare(
      `INSERT OR REPLACE INTO tasks (id, title, notes, dueDate, completed, createdAt, completedAt, estimatedPomodoros,
         completedPomodoros, priority, subtasks, recurrence, projectId, tags, "order", updatedAt, deletedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
    ),
    project: db.prepare(
      'INSERT OR REPLACE INTO projects (id, name, color, createdAt, updatedAt, deletedAt) VALUES (?, ?, ?, ?, ?, NULL)'
    ),
    session: db.prepare(
      'INSERT OR REPLACE INTO sessions (id, taskId, startedAt, durationSeconds, updatedAt, deletedAt) VALUES (?, ?, ?, ?, ?, NULL)'
    ),
    // Filters have no creation time in the contract: keep the local one when there is one.
    filter: db.prepare(
      `INSERT INTO saved_filters (id, name, tags, createdAt, updatedAt, deletedAt) VALUES (?, ?, ?, ?, ?, NULL)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, tags = excluded.tags, updatedAt = excluded.updatedAt, deletedAt = NULL`
    ),
    note: db.prepare(
      `INSERT OR REPLACE INTO notes (id, kind, title, body, color, pinned, taskId, eventId, "order", createdAt, updatedAt,
         deletedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
    ),
    event: db.prepare(
      `INSERT OR REPLACE INTO events (id, title, notes, allDay, start, "end", timeZone, rrule, exdates, recurringEventId,
         originalStart, reminders, color, projectId, createdAt, updatedAt, deletedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
    ),
    setting: db.prepare('INSERT OR REPLACE INTO settings (key, value, updatedAt) VALUES (?, ?, ?)')
  }
}

type Statements = ReturnType<typeof statements>

function writeRecord(s: Statements, change: SyncChange) {
  switch (change.entity) {
    case 'task': {
      const t = change.data!
      s.task.run(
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
      s.project.run(p.id, p.name, p.color, p.createdAt, p.updatedAt)
      return
    }
    case 'focusSession': {
      const f = change.data!
      s.session.run(f.id, f.taskId, f.startedAt, f.durationSeconds, f.updatedAt)
      return
    }
    case 'savedFilter': {
      const f = change.data!
      s.filter.run(f.id, f.name, JSON.stringify(f.tags), f.updatedAt, f.updatedAt)
      return
    }
    case 'note': {
      const n = change.data!
      s.note.run(
        n.id,
        n.kind,
        n.title,
        n.body,
        n.color,
        n.pinned ? 1 : 0,
        n.taskId,
        n.eventId,
        n.order,
        n.createdAt,
        n.updatedAt
      )
      return
    }
    case 'event': {
      const e = change.data!
      s.event.run(
        e.id,
        e.title,
        e.notes,
        e.allDay ? 1 : 0,
        e.start,
        e.end,
        e.timeZone,
        e.rrule,
        JSON.stringify(e.exdates),
        e.recurringEventId,
        e.originalStart,
        JSON.stringify(e.reminders),
        e.color,
        e.projectId,
        e.createdAt,
        e.updatedAt
      )
      return
    }
    case 'setting': {
      const v = change.data!
      s.setting.run(v.key, JSON.stringify(v.value), v.updatedAt)
    }
  }
}

function applyChange(s: Statements, change: SyncChange, now: string, resetting: boolean) {
  if (resetting) s.confirm.run(recordKey(change.entity, change.id))
  if (change.entity !== 'setting') s.unhold.run(change.entity, change.id)
  // A local edit still waiting to be pushed, and written later, wins (the server will agree).
  const local = (
    (change.entity === 'setting' ? s.settingUpdatedAt : s.updatedAt[change.entity]).get(change.id) as
      { updatedAt: string } | undefined
  )?.updatedAt
  if (local && newer(local, change.updatedAt) && s.queued.get(change.entity, change.id)) return

  if (!change.deleted) return writeRecord(s, change)
  if (change.entity === 'setting') return // settings are never deleted
  // deletedAt is when this device learned of it: local tombstones are purged 30 days after that.
  s.tombstone[change.entity].run(now, change.updatedAt, change.id)
}

/** Deletes records a resync didn't confirm, unless a local change to them is still queued or the
 *  server refused them for a plan limit (they were never on the server: see holdRecord in db.ts). */
function completeReset(db: DatabaseSync, s: Statements) {
  const keys = (db.prepare('SELECT key FROM sync_unconfirmed').all() as { key: string }[]).map((r) => r.key)
  const remove = Object.fromEntries(
    Object.entries(TABLES).map(([entity, table]) => [entity, db.prepare(`DELETE FROM ${table} WHERE id = ?`)])
  ) as Record<keyof typeof TABLES, StatementSync>
  const removeSetting = db.prepare('DELETE FROM settings WHERE key = ?')
  for (const k of keys) {
    const split = k.indexOf(':')
    const entity = k.slice(0, split) as SyncEntity
    const id = k.slice(split + 1)
    if (s.queued.get(entity, id) || s.held.get(entity, id)) continue
    if (entity === 'setting') removeSetting.run(id)
    else remove[entity].run(id)
  }
  db.exec('DELETE FROM sync_unconfirmed')
}

export function createSqliteSyncStorage(onRemoteChanges: () => void): SyncStorage {
  return {
    async getCursor() {
      const row = getDatabase().prepare('SELECT value FROM kv WHERE key = ?').get(SYNC_CURSOR_KEY) as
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
      if (!isSyncEnabled()) return
      const remove = getDatabase().prepare('DELETE FROM outbox WHERE mutationId = ?')
      runInTransaction(() => {
        for (const id of mutationIds) remove.run(id)
      })
    },

    async applyChanges(changes, cursor, options = {}) {
      if (!isSyncEnabled()) return
      const db = getDatabase()
      const now = new Date().toISOString()
      runInTransaction(() => {
        const s = statements(db)
        const resetting = db.prepare('SELECT 1 FROM sync_unconfirmed LIMIT 1').get() !== undefined
        for (const change of changes) applyChange(s, change, now, resetting)
        if (options.completeReset) completeReset(db, s)
        if (cursor !== undefined) {
          db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(SYNC_CURSOR_KEY, cursor)
        }
      })
      if (changes.length > 0 || options.completeReset) onRemoteChanges()
    },

    async beginReset() {
      if (!isSyncEnabled()) return
      runInTransaction(() => {
        const db = getDatabase()
        db.exec('DELETE FROM sync_unconfirmed')
        const insert = db.prepare('INSERT OR IGNORE INTO sync_unconfirmed (key) VALUES (?)')
        for (const [entity, table] of Object.entries(TABLES)) {
          for (const { id } of db.prepare(`SELECT id FROM ${table}`).all() as { id: string }[]) {
            insert.run(recordKey(entity as SyncEntity, id))
          }
        }
        for (const { key } of db.prepare('SELECT key FROM settings').all() as { key: string }[]) {
          insert.run(recordKey('setting', key))
        }
      })
    }
  }
}

import Dexie, { type EntityTable, type Table } from 'dexie'
import type {
  CalendarEvent,
  DeletableSyncEntity,
  FocusSession,
  Note,
  Project,
  SavedFilter,
  SyncMutation,
  Task
} from '@ekagram/contract'

// The browser's own copy of the user's data (#125), in IndexedDB. Records keep the contract's shapes
// (the same ones sync uses) plus a deletedAt tombstone, like the desktop's SQLite tables, so signing
// in later can upload them as they are (#124).

/** A record as stored: the contract shape, plus when it was deleted (null while live). */
export type Stored<T> = T & { deletedAt: string | null }

export interface StoredFilter extends Stored<SavedFilter> {
  /** Filters list in creation order; the contract has no creation time, so it's kept here. */
  createdAt: string
}

export interface StoredSetting {
  key: string
  value: unknown
  updatedAt: string
}

export interface KvEntry {
  key: string
  value: unknown
}

/** A local change waiting to be pushed (signed in only). `seq` keeps them in order. */
export interface OutboxEntry {
  seq?: number
  mutationId: string
  entity: string
  recordId: string
  mutation: SyncMutation
}

/** A record the server refused for a plan limit: kept here, uploaded once there's room (#119). */
export interface HeldEntry {
  entity: DeletableSyncEntity
  recordId: string
  /** When the server refused it: records go back up oldest first. */
  heldAt: number
}

export type LocalDatabase = Dexie & {
  tasks: EntityTable<Stored<Task>, 'id'>
  projects: EntityTable<Stored<Project>, 'id'>
  sessions: EntityTable<Stored<FocusSession>, 'id'>
  filters: EntityTable<StoredFilter, 'id'>
  notes: EntityTable<Stored<Note>, 'id'>
  events: EntityTable<Stored<CalendarEvent>, 'id'>
  settings: EntityTable<StoredSetting, 'key'>
  kv: EntityTable<KvEntry, 'key'>
  outbox: EntityTable<OutboxEntry, 'seq'>
  /** Records not yet received again during a resync (ADR 0004): `entity:id`. */
  unconfirmed: EntityTable<{ key: string }, 'key'>
  held: Table<HeldEntry, [DeletableSyncEntity, string]>
}

/** Each synced entity's table: the one map every reader of records by entity uses. */
export function tablesByEntity(db: LocalDatabase): Record<DeletableSyncEntity, Table> {
  return {
    task: db.tasks,
    project: db.projects,
    focusSession: db.sessions,
    savedFilter: db.filters,
    note: db.notes,
    event: db.events
  }
}

/** Every synced record table. */
export const recordTables = (db: LocalDatabase): Table[] => Object.values(tablesByEntity(db))

/** Empties every record table and the settings (a browser's signed-out data, once it's moved into an
 *  account): the same tables as recordTables, so a new kind of record can't be left behind. */
export async function clearLocalRecords(db: LocalDatabase): Promise<void> {
  const tables = [...recordTables(db), db.settings]
  await db.transaction('rw', tables, () => Promise.all(tables.map((table) => table.clear())))
}

/** The database a signed-in account's copy lives in; signed out, the browser uses `ekagram`. */
export const accountDatabaseName = (userId: string) => `ekagram-${userId}`

/** Opens (creating or upgrading) the local database. Each name is a separate database. */
export function openLocalDatabase(name = 'ekagram'): LocalDatabase {
  const db = new Dexie(name) as LocalDatabase
  // Only indexed fields are listed; records hold every field. Append new versions, never edit one.
  db.version(1).stores({
    tasks: 'id, deletedAt, projectId',
    projects: 'id, deletedAt',
    sessions: 'id, deletedAt',
    filters: 'id, deletedAt, createdAt',
    settings: 'key',
    kv: 'key'
  })
  // Sync (#124): the outbox, resync bookkeeping and records held back by a plan limit. A database for
  // local mode has them too, empty.
  db.version(2).stores({
    outbox: '++seq, mutationId, [entity+recordId]',
    unconfirmed: 'key',
    held: '[entity+recordId], entity, [entity+heldAt]'
  })
  // Notes and sticky notes (#136).
  db.version(3).stores({ notes: 'id, deletedAt' })
  // Calendar events (#141); a series' overrides are found by recurringEventId, a project's by projectId.
  db.version(4).stores({ events: 'id, deletedAt, recurringEventId, projectId' })
  return db
}

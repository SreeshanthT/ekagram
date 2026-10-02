import Dexie, { type EntityTable } from 'dexie'
import type { FocusSession, Project, SavedFilter, Task } from '@ekagram/contract'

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

export type LocalDatabase = Dexie & {
  tasks: EntityTable<Stored<Task>, 'id'>
  projects: EntityTable<Stored<Project>, 'id'>
  sessions: EntityTable<Stored<FocusSession>, 'id'>
  filters: EntityTable<StoredFilter, 'id'>
  settings: EntityTable<StoredSetting, 'key'>
  kv: EntityTable<KvEntry, 'key'>
}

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
  return db
}

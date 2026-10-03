import {
  settingsSchema,
  type DeletableSyncEntity,
  type CalendarEvent,
  type FocusSession,
  type Note,
  type Project,
  type SavedFilter,
  type SyncChange,
  type Task
} from '@ekagram/contract'
import { getTableColumns, type SQL } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import {
  focusSessionFromRow,
  focusSessionToRow,
  eventFromRow,
  eventToRow,
  noteFromRow,
  noteToRow,
  projectFromRow,
  projectToRow,
  savedFilterFromRow,
  savedFilterToRow,
  taskFromRow,
  taskToRow
} from '../db/mappers'
import { excluded } from '../db/client'
import { events, focusSessions, notes, projects, savedFilters, tasks, type userSettings } from '../db/schema'

// The sync registry (ADR 0004): every entity that syncs as whole records is described once here, and
// push, pull and retention work from these descriptions. A new entity (notes, events) is a table with
// the sync columns and trigger, a contract schema, and an entry below. Settings sync per key and are
// handled beside the registry, in push.ts and pull.ts.

type SyncedTable =
  typeof tasks | typeof projects | typeof focusSessions | typeof savedFilters | typeof notes | typeof events

export interface RecordEntity {
  entity: DeletableSyncEntity
  table: SyncedTable
  toRow(userId: string, data: never): Record<string, unknown>
  fromRow(row: never): Extract<SyncChange, { entity: DeletableSyncEntity }>['data']
  /** Columns an update from sync never changes (e.g. a creation time the contract doesn't carry). */
  keepOnUpdate?: string[]
}

/** Typed constructor: ties each entry's row conversion to its table and contract type. */
function record<Table extends SyncedTable, Entity>(entry: {
  entity: DeletableSyncEntity
  table: Table
  toRow(userId: string, data: Entity): Table['$inferInsert']
  fromRow(row: Table['$inferSelect']): Entity
  keepOnUpdate?: (keyof Table['$inferInsert'] & string)[]
}): RecordEntity {
  return entry as unknown as RecordEntity
}

export const RECORD_ENTITIES: Record<DeletableSyncEntity, RecordEntity> = {
  task: record<typeof tasks, Task>({
    entity: 'task',
    table: tasks,
    toRow: taskToRow,
    fromRow: taskFromRow
  }),
  project: record<typeof projects, Project>({
    entity: 'project',
    table: projects,
    toRow: projectToRow,
    fromRow: projectFromRow
  }),
  focusSession: record<typeof focusSessions, FocusSession>({
    entity: 'focusSession',
    table: focusSessions,
    toRow: focusSessionToRow,
    fromRow: focusSessionFromRow
  }),
  savedFilter: record<typeof savedFilters, SavedFilter>({
    entity: 'savedFilter',
    table: savedFilters,
    toRow: (userId, filter) => savedFilterToRow(userId, filter),
    fromRow: savedFilterFromRow,
    // The contract has no creation time for filters; the first write's stays.
    keepOnUpdate: ['createdAt']
  }),
  note: record<typeof notes, Note>({
    entity: 'note',
    table: notes,
    toRow: noteToRow,
    fromRow: noteFromRow
  }),
  event: record<typeof events, CalendarEvent>({
    entity: 'event',
    table: events,
    toRow: eventToRow,
    fromRow: eventFromRow
  })
}

/** A record row as a sync change (a tombstone carries no data). */
export function recordChange(
  entry: RecordEntity,
  row: { id: string; serverVersion: bigint; updatedAt: Date; deletedAt: Date | null }
) {
  const deleted = row.deletedAt !== null
  return {
    entity: entry.entity,
    id: row.id,
    version: row.serverVersion.toString(),
    updatedAt: row.updatedAt.toISOString(),
    deleted,
    data: deleted ? null : entry.fromRow(row as never)
  } as SyncChange
}

const SETTING_KEYS = new Set<string>(settingsSchema.keyof().options)

/** A setting row as a sync change, or null for a key this API doesn't know (from a newer client). */
export function settingChange(row: typeof userSettings.$inferSelect): SyncChange | null {
  if (!SETTING_KEYS.has(row.key)) return null
  return {
    entity: 'setting',
    id: row.key,
    version: row.serverVersion.toString(),
    updatedAt: row.updatedAt.toISOString(),
    deleted: false,
    data: { key: row.key, value: row.value, updatedAt: row.updatedAt.toISOString() }
  } as SyncChange
}

/**
 * The SET clause for a last-write-wins upsert: every column from the incoming row (Postgres'
 * EXCLUDED), except the key, the server-assigned version and `keepOnUpdate` columns.
 */
export function upsertSet(entry: RecordEntity): Record<string, SQL> {
  const skip = new Set(['userId', 'id', 'serverVersion', ...(entry.keepOnUpdate ?? [])])
  return Object.fromEntries(
    Object.entries(getTableColumns(entry.table as PgTable))
      .filter(([key]) => !skip.has(key))
      .map(([key, column]) => [key, excluded(column.name)])
  )
}

import { z } from 'zod'
import { idSchema, isoDateTimeSchema } from './common'
import { SYNC_PULL_DEFAULT_LIMIT, SYNC_PULL_MAX_LIMIT, SYNC_PUSH_MAX_MUTATIONS } from './constants'
import { createFocusSessionSchema } from './resources'
import { noteSchema } from './note'
import { checkEvent, eventFieldsSchema, eventSchema } from './event'
import { projectSchema, savedFilterSchema } from './project'
import { settingsSchema, type Settings } from './settings'
import { taskSchema } from './task'
import { focusSessionSchema } from './timer'

// The sync protocol (ADR 0004): clients push batches of mutations from an outbox and pull every
// change after a cursor. Conflicts are resolved per record by last write wins on `updatedAt`.

/** Entity types that sync. Adding one extends this list and the server's sync registry. */
export const syncEntitySchema = z.enum(['task', 'project', 'focusSession', 'savedFilter', 'note', 'event', 'setting'])
export type SyncEntity = z.infer<typeof syncEntitySchema>

/** Entities that can be deleted (tombstoned). Settings can only be changed. */
export const deletableSyncEntitySchema = z.enum(['task', 'project', 'focusSession', 'savedFilter', 'note', 'event'])
export type DeletableSyncEntity = z.infer<typeof deletableSyncEntitySchema>

/** Sync compares edit times, so they must be real instants (entities elsewhere accept any string). */
const syncTimestamp = { updatedAt: isoDateTimeSchema }
/** Every stored instant must parse; the entity schemas are looser for older local data. */
const created = { createdAt: isoDateTimeSchema }

/** One setting as it syncs: settings merge per key, so each key is its own record. */
export const syncedSettingSchema = z
  .object({ key: settingsSchema.keyof(), value: z.unknown(), ...syncTimestamp })
  .superRefine((setting, ctx) => {
    const result = settingsSchema.shape[setting.key].safeParse(setting.value)
    if (!result.success) {
      for (const issue of result.error.issues) ctx.addIssue({ ...issue, path: ['value', ...issue.path] })
    }
  })
export type SyncedSetting = { [K in keyof Settings]: { key: K; value: Settings[K]; updatedAt: string } }[keyof Settings]

/** Upserts carry the whole record: the newest `updatedAt` wins, whichever device it came from. */
const upsert = <E extends SyncEntity, T extends z.ZodType>(entity: E, data: T) =>
  z.object({ mutationId: idSchema, op: z.literal('upsert'), entity: z.literal(entity), data })

export const syncMutationSchema = z.union([
  upsert('task', taskSchema.extend({ ...created, ...syncTimestamp })),
  upsert('project', projectSchema.extend({ ...created, ...syncTimestamp })),
  upsert(
    'focusSession',
    focusSessionSchema.extend({
      id: idSchema,
      taskId: idSchema.nullable(),
      eventId: createFocusSessionSchema.shape.eventId,
      startedAt: isoDateTimeSchema,
      durationSeconds: createFocusSessionSchema.shape.durationSeconds,
      ...syncTimestamp
    })
  ),
  upsert('savedFilter', savedFilterSchema.extend(syncTimestamp)),
  upsert('note', noteSchema.extend({ ...created, ...syncTimestamp })),
  upsert('event', eventFieldsSchema.extend({ ...created, ...syncTimestamp }).superRefine(checkEvent)),
  upsert('setting', syncedSettingSchema),
  z.object({
    mutationId: idSchema,
    op: z.literal('delete'),
    entity: deletableSyncEntitySchema,
    id: idSchema,
    /** When the record was deleted; loses to an edit made later on another device. */
    ...syncTimestamp
  })
])
export type SyncMutation = z.infer<typeof syncMutationSchema>

// Size limits (SYNC_PUSH_MAX_*, SYNC_PULL_*) live in ./constants, readable without zod.

export const syncPushBodySchema = z.object({
  /** Applied in order. `mutationId` makes each one idempotent: a retried push returns the same results. */
  mutations: z.array(syncMutationSchema).min(1).max(SYNC_PUSH_MAX_MUTATIONS)
})
export type SyncPushBody = z.infer<typeof syncPushBodySchema>

/**
 * - `applied`: the mutation is now the server's state.
 * - `stale`: the server already had a newer edit of the record (or a delete of a record it never had);
 *   nothing changed. `current` is the server's record: store it, since a pull after a cursor the
 *   client already has won't return it again.
 * - `rejected`: not allowed, see `reason` (e.g. a plan limit). The client should drop it.
 * Every status is final: the client removes the mutation from its outbox.
 */
export const syncMutationStatusSchema = z.enum(['applied', 'stale', 'rejected'])
export type SyncMutationStatus = z.infer<typeof syncMutationStatusSchema>

export const syncRejectionReasonSchema = z.enum(['limit_reached'])
export type SyncRejectionReason = z.infer<typeof syncRejectionReasonSchema>

const MAX_VERSION = 2n ** 63n - 1n

/**
 * A sync cursor, opaque to clients: store the one each pull returns and send it back. "0" starts
 * from the beginning. (It's the last version seen; an `r` prefix marks a resync still in progress.)
 */
const CURSOR = /^r?\d{1,19}$/

export const syncCursorSchema = z
  .string()
  // One check: a refinement would also run on strings the pattern already rejected.
  .refine((c) => CURSOR.test(c) && BigInt(c.replace('r', '')) <= MAX_VERSION, 'must be a cursor returned by /sync/pull')

export const syncPullQuerySchema = z.object({
  since: syncCursorSchema.default('0'),
  limit: z.coerce.number().int().min(1).max(SYNC_PULL_MAX_LIMIT).default(SYNC_PULL_DEFAULT_LIMIT)
})
export type SyncPullQuery = z.infer<typeof syncPullQuerySchema>

const change = <E extends SyncEntity, T extends z.ZodType>(entity: E, data: T) =>
  z.object({
    entity: z.literal(entity),
    id: idSchema,
    version: z.string(),
    /** When the record (or its deletion) was last written: compare with local edits (last write wins). */
    updatedAt: z.string(),
    /** A tombstone: the record was deleted, `data` is null. */
    deleted: z.boolean(),
    data: data.nullable()
  })

export const syncChangeSchema = z.discriminatedUnion('entity', [
  change('task', taskSchema),
  change('project', projectSchema),
  change('focusSession', focusSessionSchema),
  change('savedFilter', savedFilterSchema),
  change('note', noteSchema),
  change('event', eventSchema),
  change('setting', z.object({ key: settingsSchema.keyof(), value: z.unknown(), updatedAt: z.string() }))
])
export type SyncChange = z.infer<typeof syncChangeSchema>

export const syncMutationResultSchema = z.object({
  mutationId: idSchema,
  status: syncMutationStatusSchema,
  /** The record's version after an applied mutation (a decimal string: versions exceed 2^53). */
  version: z.string().nullable(),
  reason: syncRejectionReasonSchema.optional(),
  /** With `stale`: the record as the server has it, or null if it doesn't have it. */
  current: syncChangeSchema.nullable().optional()
})
export type SyncMutationResult = z.infer<typeof syncMutationResultSchema>

export const syncPushResultSchema = z.object({ results: z.array(syncMutationResultSchema) })
export type SyncPushResult = z.infer<typeof syncPushResultSchema>

export const syncPullResultSchema = z.object({
  /** In version order. Apply them in order, then store `cursor`. */
  changes: z.array(syncChangeSchema),
  /** Pass as `since` next time. */
  cursor: syncCursorSchema,
  /** More changes are waiting: pull again right away with the new cursor. */
  hasMore: z.boolean(),
  /**
   * The given cursor was too old: deletions since then have been purged, so the client can't catch up
   * incrementally. This response starts from the beginning; after the last page (hasMore false) the
   * client should drop every synced record it did not receive.
   */
  reset: z.boolean()
})
export type SyncPullResult = z.infer<typeof syncPullResultSchema>

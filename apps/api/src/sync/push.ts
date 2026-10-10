import type {
  DeletableSyncEntity,
  SyncChange,
  SyncEntity,
  SyncMutation,
  SyncMutationResult,
  SyncMutationStatus,
  SyncRejectionReason
} from '@ekagram/contract'
import { and, eq, inArray, isNull, lt, sql } from 'drizzle-orm'
import { excluded, type Db, type Tx } from '../db/client'
import { syncMutations, userSettings } from '../db/schema'
import { RECORD_ENTITIES, recordChange, settingChange, upsertSet } from './registry'

/**
 * Plan limits on sync (#119). Asked before a push would give the user a record they don't have live
 * (a new one, or reviving a deleted one); edits and deletes are always allowed. Without it, nothing
 * is limited.
 */
export interface SyncEntitlements {
  canCreate(tx: Tx, userId: string, entity: SyncEntity): Promise<boolean>
  /** Told when the push adds (+1) or removes (-1) one of the user's live records, so a limit can keep
   *  counting within the push instead of counting again for every new record. */
  liveChanged?(tx: Tx, userId: string, entity: SyncEntity, delta: 1 | -1): void
}

export interface PushOptions {
  entitlements?: SyncEntitlements
  /** The server's clock (tests pass their own). */
  now?: () => Date
  /** The session pushing: real-time notices of this change skip its own stream (#245). */
  originSession?: string
}

interface Outcome {
  status: SyncMutationStatus
  version: bigint | null
  reason?: SyncRejectionReason
}

type RecordMutation = Extract<SyncMutation, { entity: DeletableSyncEntity }>

/** The lock the version trigger takes per user (drizzle/0001): holding it for the whole push makes a
 *  user's pushes run one at a time, so the idempotency lookup below can't race a concurrent retry. */
const lockUser = (tx: Tx, userId: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'ekagram.sync:' + userId}, 0))`)

/** The record a mutation targets: its id, or its key for a setting. */
const targetId = (m: SyncMutation) =>
  m.op === 'delete' ? m.id : m.entity === 'setting' ? m.data.key : (m.data as { id: string }).id

const key = (entity: SyncEntity, id: string) => `${entity}\u0000${id}`

/**
 * Applies a batch of mutations in order, in one transaction, and returns one result per mutation.
 * Each record keeps whichever write has the newest `updatedAt` (last write wins, ADR 0004); a
 * mutation id seen before returns its original result without being applied again.
 */
export async function pushMutations(
  // Within another transaction (a Tx), this one is a savepoint in it.
  db: Db | Tx,
  userId: string,
  mutations: SyncMutation[],
  { entitlements, now = () => new Date(), originSession }: PushOptions = {}
): Promise<SyncMutationResult[]> {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId)
    // Read by the notify trigger (drizzle/0016_sync_notify.sql), for this transaction only.
    if (originSession) await tx.execute(sql`SELECT set_config('ekagram.origin_session', ${originSession}, true)`)

    const seen = new Map<string, Outcome>()
    const previous = await tx
      .select()
      .from(syncMutations)
      .where(
        and(
          eq(syncMutations.userId, userId),
          inArray(syncMutations.mutationId, [...new Set(mutations.map((m) => m.mutationId))])
        )
      )
    for (const row of previous) {
      seen.set(row.mutationId, {
        status: row.status as SyncMutationStatus,
        version: row.version,
        reason: (row.reason as SyncRejectionReason | null) ?? undefined
      })
    }

    const pending = mutations.filter((m) => !seen.has(m.mutationId))
    // Which targeted records the user has live, kept current as the batch applies; only needed to
    // decide when to ask the plan limits.
    const live = entitlements ? await liveRecords(tx, userId, pending) : null

    const fresh = new Map<string, Outcome>()
    for (const mutation of pending) {
      if (seen.has(mutation.mutationId)) continue // repeated within this batch
      const outcome = await apply(tx, userId, mutation, now(), entitlements, live)
      seen.set(mutation.mutationId, outcome)
      fresh.set(mutation.mutationId, outcome)
    }

    if (fresh.size > 0) {
      await tx.insert(syncMutations).values(
        [...fresh].map(([mutationId, o]) => ({
          userId,
          mutationId,
          status: o.status,
          version: o.version,
          reason: o.reason ?? null
        }))
      )
    }

    // A stale mutation lost to a newer write the client may never pull (its cursor can already be past
    // it), so the result carries the record as it is now. Also for replays: the state may have moved on.
    const stale = mutations.filter((m) => seen.get(m.mutationId)!.status === 'stale')
    const current = await currentRecords(tx, userId, stale)

    return mutations.map((m) => {
      const o = seen.get(m.mutationId)!
      return {
        mutationId: m.mutationId,
        status: o.status,
        version: o.version === null ? null : o.version.toString(),
        ...(o.reason ? { reason: o.reason } : {}),
        ...(o.status === 'stale' ? { current: current.get(key(m.entity, targetId(m))) ?? null } : {})
      }
    })
  })
}

/** Keys of the targeted records the user currently has live (not deleted): one query per entity. */
async function liveRecords(tx: Tx, userId: string, mutations: SyncMutation[]): Promise<Set<string>> {
  const live = new Set<string>()
  for (const entry of Object.values(RECORD_ENTITIES)) {
    const ids = mutations.filter((m) => m.entity === entry.entity).map(targetId)
    if (ids.length === 0) continue
    const { table } = entry
    const rows = await tx
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.userId, userId), inArray(table.id, ids), isNull(table.deletedAt)))
    for (const row of rows) live.add(key(entry.entity, row.id))
  }
  return live
}

/** The server's copy of each record the mutations target: one query per entity. */
async function currentRecords(tx: Tx, userId: string, mutations: SyncMutation[]): Promise<Map<string, SyncChange>> {
  const found = new Map<string, SyncChange>()
  for (const entry of Object.values(RECORD_ENTITIES)) {
    const ids = mutations.filter((m) => m.entity === entry.entity).map(targetId)
    if (ids.length === 0) continue
    const { table } = entry
    const rows = await tx
      .select()
      .from(table)
      .where(and(eq(table.userId, userId), inArray(table.id, ids)))
    for (const row of rows) found.set(key(entry.entity, row.id), recordChange(entry, row))
  }
  const keys = mutations.filter((m) => m.entity === 'setting').map(targetId)
  if (keys.length > 0) {
    const rows = await tx
      .select()
      .from(userSettings)
      .where(and(eq(userSettings.userId, userId), inArray(userSettings.key, keys)))
    for (const row of rows) {
      const change = settingChange(row)
      if (change) found.set(key('setting', row.key), change)
    }
  }
  return found
}

/** A clock running ahead can't make an edit win forever: nothing is later than the server's now. */
const clamp = (updatedAt: string, now: Date) => new Date(Math.min(Date.parse(updatedAt), now.getTime()))

const outcome = (row: { version: bigint } | undefined): Outcome =>
  row ? { status: 'applied', version: row.version } : { status: 'stale', version: null }

async function apply(
  tx: Tx,
  userId: string,
  mutation: SyncMutation,
  now: Date,
  entitlements: SyncEntitlements | undefined,
  live: Set<string> | null
): Promise<Outcome> {
  if (mutation.entity === 'setting' && mutation.op === 'upsert') {
    const { key: settingKey, value } = mutation.data
    return outcome(
      (
        await tx
          .insert(userSettings)
          .values({ userId, key: settingKey, value, updatedAt: clamp(mutation.data.updatedAt, now) })
          .onConflictDoUpdate({
            target: [userSettings.userId, userSettings.key],
            set: { value: excluded('value'), updatedAt: excluded('updated_at') },
            setWhere: sql`${userSettings.updatedAt} < ${excluded('updated_at')}`
          })
          .returning({ version: userSettings.serverVersion })
      )[0]
    )
  }

  const record = mutation as RecordMutation
  const entry = RECORD_ENTITIES[record.entity]
  const { table } = entry
  const recordKey = key(record.entity, targetId(record))

  if (record.op === 'delete') {
    const at = clamp(record.updatedAt, now)
    const result = outcome(
      (
        await tx
          .update(table)
          // updated_at decides conflicts (the client's time); deleted_at is when the server learned of
          // the delete, so retention counts from then even when the delete was made offline long ago.
          .set({ deletedAt: now, updatedAt: at })
          .where(and(eq(table.userId, userId), eq(table.id, record.id), lt(table.updatedAt, at)))
          .returning({ version: table.serverVersion })
      )[0]
    )
    // Nothing updated: a newer edit exists, or the record was never here (nothing to delete).
    if (result.status === 'applied' && live?.delete(recordKey)) {
      entitlements?.liveChanged?.(tx, userId, record.entity, -1)
    }
    return result
  }

  // Creating a record, or reviving a deleted one, counts against the plan; editing a live one doesn't.
  const adds = entitlements !== undefined && live !== null && !live.has(recordKey)
  if (adds && !(await entitlements.canCreate(tx, userId, record.entity))) {
    // An edit older than the stored record wouldn't apply anyway, so it is stale (with `current`), not
    // over the limit: the client still learns what the record is now, e.g. that it was deleted since.
    const [stored] = await tx
      .select({ updatedAt: table.updatedAt })
      .from(table)
      .where(and(eq(table.userId, userId), eq(table.id, targetId(record))))
    if (stored && stored.updatedAt >= clamp(record.data.updatedAt, now)) return { status: 'stale', version: null }
    return { status: 'rejected', version: null, reason: 'limit_reached' }
  }

  const data = { ...record.data, updatedAt: clamp(record.data.updatedAt, now).toISOString() }
  // Insert, or overwrite (reviving a tombstone) only if this edit is newer: one atomic statement.
  const result = outcome(
    (
      await tx
        .insert(table)
        .values(entry.toRow(userId, data as never) as never)
        .onConflictDoUpdate({
          target: [table.userId, table.id],
          set: upsertSet(entry),
          setWhere: sql`${table.updatedAt} < ${excluded('updated_at')}`
        })
        .returning({ version: table.serverVersion })
    )[0]
  )
  if (result.status === 'applied' && adds) {
    live.add(recordKey)
    entitlements.liveChanged?.(tx, userId, record.entity, 1)
  }
  return result
}

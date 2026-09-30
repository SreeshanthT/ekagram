import type {
  SyncChange,
  SyncEntity,
  SyncMutation,
  SyncMutationResult,
  SyncMutationStatus,
  SyncRejectionReason
} from '@ekagram/contract'
import { and, eq, inArray, lt, sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { syncMutations, userSettings } from '../db/schema'
import { RECORD_ENTITIES, recordChange, settingChange, upsertSet } from './registry'

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * Plan limits on sync (#119). Asked only before a push would create a record the user doesn't have
 * yet; edits and deletes are always allowed. Without it, nothing is limited.
 */
export interface SyncEntitlements {
  canCreate(tx: Tx, userId: string, entity: SyncEntity): Promise<boolean>
}

export interface PushOptions {
  entitlements?: SyncEntitlements
  /** The server's clock (tests pass their own). */
  now?: () => Date
}

interface Outcome {
  status: SyncMutationStatus
  version: bigint | null
  reason?: SyncRejectionReason
}

/** The lock the version trigger takes per user (drizzle/0001): holding it for the whole push makes a
 *  user's pushes run one at a time, so the idempotency lookup below can't race a concurrent retry. */
const lockUser = (tx: Tx, userId: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'ekagram.sync:' + userId}, 0))`)

/**
 * Applies a batch of mutations in order, in one transaction, and returns one result per mutation.
 * Each record keeps whichever write has the newest `updatedAt` (last write wins, ADR 0004); a
 * mutation id seen before returns its original result without being applied again.
 */
export async function pushMutations(
  db: Db,
  userId: string,
  mutations: SyncMutation[],
  { entitlements, now = () => new Date() }: PushOptions = {}
): Promise<SyncMutationResult[]> {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId)

    const ids = [...new Set(mutations.map((m) => m.mutationId))]
    const seen = new Map<string, Outcome>()
    const previous = await tx
      .select()
      .from(syncMutations)
      .where(and(eq(syncMutations.userId, userId), inArray(syncMutations.mutationId, ids)))
    for (const row of previous) {
      seen.set(row.mutationId, {
        status: row.status as SyncMutationStatus,
        version: row.version,
        reason: (row.reason as SyncRejectionReason | null) ?? undefined
      })
    }

    const fresh = new Map<string, Outcome>()
    for (const mutation of mutations) {
      if (seen.has(mutation.mutationId)) continue
      const outcome = await apply(tx, userId, mutation, now(), entitlements)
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
    const results: SyncMutationResult[] = []
    for (const m of mutations) {
      const o = seen.get(m.mutationId)!
      results.push({
        mutationId: m.mutationId,
        status: o.status,
        version: o.version === null ? null : o.version.toString(),
        ...(o.reason ? { reason: o.reason } : {}),
        ...(o.status === 'stale' ? { current: await currentRecord(tx, userId, m) } : {})
      })
    }
    return results
  })
}

/** The server's copy of the record a mutation targets, or null if it has none. */
async function currentRecord(tx: Tx, userId: string, mutation: SyncMutation): Promise<SyncChange | null> {
  if (mutation.entity === 'setting' && mutation.op === 'upsert') {
    const [row] = await tx
      .select()
      .from(userSettings)
      .where(and(eq(userSettings.userId, userId), eq(userSettings.key, mutation.data.key)))
    return row ? settingChange(row) : null
  }
  const entry = RECORD_ENTITIES[mutation.entity as keyof typeof RECORD_ENTITIES]
  const id = mutation.op === 'delete' ? mutation.id : (mutation.data as { id: string }).id
  const [row] = await tx
    .select()
    .from(entry.table)
    .where(and(eq(entry.table.userId, userId), eq(entry.table.id, id)))
  return row ? recordChange(entry, row) : null
}

/** A clock running ahead can't make an edit win forever: nothing is later than the server's now. */
const clamp = (updatedAt: string, now: Date) => new Date(Math.min(Date.parse(updatedAt), now.getTime()))

async function apply(
  tx: Tx,
  userId: string,
  mutation: SyncMutation,
  now: Date,
  entitlements: SyncEntitlements | undefined
): Promise<Outcome> {
  if (mutation.op === 'delete') {
    const { table } = RECORD_ENTITIES[mutation.entity]
    const at = clamp(mutation.updatedAt, now)
    const [row] = await tx
      .update(table)
      .set({ deletedAt: at, updatedAt: at })
      .where(and(eq(table.userId, userId), eq(table.id, mutation.id), lt(table.updatedAt, at)))
      .returning({ version: table.serverVersion })
    // Nothing updated: a newer edit exists, or the record was never here (nothing to delete).
    return row ? { status: 'applied', version: row.version } : { status: 'stale', version: null }
  }

  if (mutation.entity === 'setting') {
    const { key, value } = mutation.data
    const at = clamp(mutation.data.updatedAt, now)
    const [row] = await tx
      .insert(userSettings)
      .values({ userId, key, value, updatedAt: at })
      .onConflictDoUpdate({
        target: [userSettings.userId, userSettings.key],
        set: { value: sql.raw('excluded."value"'), updatedAt: sql.raw('excluded."updated_at"') },
        setWhere: sql`${userSettings.updatedAt} < excluded."updated_at"`
      })
      .returning({ version: userSettings.serverVersion })
    return row ? { status: 'applied', version: row.version } : { status: 'stale', version: null }
  }

  const entry = RECORD_ENTITIES[mutation.entity]
  const { table } = entry
  const data = { ...mutation.data, updatedAt: clamp(mutation.data.updatedAt, now).toISOString() }

  if (entitlements) {
    const [existing] = await tx
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.userId, userId), eq(table.id, data.id)))
    if (!existing && !(await entitlements.canCreate(tx, userId, mutation.entity))) {
      return { status: 'rejected', version: null, reason: 'limit_reached' }
    }
  }

  // Insert, or overwrite (reviving a tombstone) only if this edit is newer: one atomic statement.
  const [row] = await tx
    .insert(table)
    .values(entry.toRow(userId, data as never) as never)
    .onConflictDoUpdate({
      target: [table.userId, table.id],
      set: upsertSet(entry),
      setWhere: sql`${table.updatedAt} < excluded."updated_at"`
    })
    .returning({ version: table.serverVersion })
  return row ? { status: 'applied', version: row.version } : { status: 'stale', version: null }
}

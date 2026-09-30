import type { SyncChange, SyncPullResult } from '@ekagram/contract'
import { and, asc, eq, gt } from 'drizzle-orm'
import type { Db } from '../db/client'
import { syncWatermarks, userSettings } from '../db/schema'
import { RECORD_ENTITIES, recordChange, settingChange } from './registry'

interface Versioned {
  version: bigint
  change: SyncChange | null
}

/**
 * Every change to the user's records after `since`, in version order, `limit` at a time.
 *
 * All reads happen in one REPEATABLE READ snapshot. Versions of one user's writes become visible in
 * order (drizzle/0001), so a snapshot always holds a gap-free prefix of them; reading the tables in
 * separate snapshots could miss a write that commits between two of the reads.
 */
export async function pullChanges(db: Db, userId: string, since: bigint, limit: number): Promise<SyncPullResult> {
  return db.transaction(
    async (tx) => {
      const [watermark] = await tx.select().from(syncWatermarks).where(eq(syncWatermarks.userId, userId))
      // Deletions up to the watermark have been purged: a cursor below it would miss them.
      const reset = since > 0n && watermark !== undefined && since < watermark.purgedVersion
      const from = reset ? 0n : since

      // One after another: a transaction is one connection, which runs one query at a time anyway.
      const batches: Versioned[][] = []
      for (const entry of Object.values(RECORD_ENTITIES)) {
        const { table } = entry
        const rows = await tx
          .select()
          .from(table)
          .where(and(eq(table.userId, userId), gt(table.serverVersion, from)))
          .orderBy(asc(table.serverVersion))
          .limit(limit + 1)
        batches.push(rows.map((row) => ({ version: row.serverVersion, change: recordChange(entry, row) })))
      }
      const settingRows = await tx
        .select()
        .from(userSettings)
        .where(and(eq(userSettings.userId, userId), gt(userSettings.serverVersion, from)))
        .orderBy(asc(userSettings.serverVersion))
        .limit(limit + 1)
      // Keys this API doesn't know (written by a newer client) are skipped, but still move the cursor.
      batches.push(settingRows.map((row) => ({ version: row.serverVersion, change: settingChange(row) })))

      // Each list is sorted and holds up to limit + 1 rows, so the first `limit` of the merged list
      // are exactly the next `limit` changes overall.
      const merged = batches.flat().sort((a, b) => (a.version < b.version ? -1 : a.version > b.version ? 1 : 0))
      const page = merged.slice(0, limit)
      const last = page.at(-1)?.version ?? from
      return {
        changes: page.flatMap((v) => (v.change ? [v.change] : [])),
        cursor: last.toString(),
        hasMore: merged.length > limit,
        reset
      }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' }
  )
}

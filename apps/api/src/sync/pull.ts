import { SYNC_PULL_MAX_BYTES, type SyncChange, type SyncPullResult } from '@ekagram/contract'
import { and, asc, eq, gt } from 'drizzle-orm'
import type { Db } from '../db/client'
import { syncWatermarks, userSettings } from '../db/schema'
import { RECORD_ENTITIES, recordChange, settingChange } from './registry'

/** A row found by the pull, turned into a change only if it makes the page. */
interface Found {
  version: bigint
  change: () => SyncChange | null
}

const byVersion = (a: Found, b: Found) => (a.version < b.version ? -1 : a.version > b.version ? 1 : 0)

/**
 * Every change to the user's records after the cursor, in version order, `limit` at a time.
 *
 * All reads happen in one REPEATABLE READ snapshot. Versions of one user's writes become visible in
 * order (drizzle/0001), so a snapshot always holds a gap-free prefix of them; reading the tables in
 * separate snapshots could miss a write that commits between two of the reads.
 *
 * Resync: a cursor below the user's watermark would miss purged deletions, so the pull starts again
 * from the beginning with `reset`. Its pages carry an `r` cursor, which continues the resync instead
 * of triggering a new one, and its last page returns a cursor at or above the watermark.
 */
export async function pullChanges(
  db: Db,
  userId: string,
  cursor: string,
  limit: number,
  maxBytes = SYNC_PULL_MAX_BYTES
): Promise<SyncPullResult> {
  return db.transaction(
    async (tx) => {
      const [mark] = await tx.select().from(syncWatermarks).where(eq(syncWatermarks.userId, userId))
      const watermark = mark?.purgedVersion ?? 0n
      const resuming = cursor.startsWith('r')
      const since = BigInt(resuming ? cursor.slice(1) : cursor)
      const reset = resuming || (since > 0n && since < watermark)
      const from = reset && !resuming ? 0n : since

      // One after another: a transaction is one connection, which runs one query at a time anyway.
      const found: Found[] = []
      for (const entry of Object.values(RECORD_ENTITIES)) {
        const { table } = entry
        const rows = await tx
          .select()
          .from(table)
          .where(and(eq(table.userId, userId), gt(table.serverVersion, from)))
          .orderBy(asc(table.serverVersion))
          .limit(limit + 1)
        for (const row of rows) found.push({ version: row.serverVersion, change: () => recordChange(entry, row) })
      }
      const settingRows = await tx
        .select()
        .from(userSettings)
        .where(and(eq(userSettings.userId, userId), gt(userSettings.serverVersion, from)))
        .orderBy(asc(userSettings.serverVersion))
        .limit(limit + 1)
      // Keys this API doesn't know (written by a newer client) are skipped, but still move the cursor.
      for (const row of settingRows) found.push({ version: row.serverVersion, change: () => settingChange(row) })

      // Each list is sorted and holds up to limit + 1 rows, so the first `limit` of the merged list
      // are exactly the next `limit` changes overall. Only those are converted.
      found.sort(byVersion)
      const candidates = found.slice(0, limit)
      // The page also ends where its changes would pass maxBytes; the rest come on the next page.
      const changes: SyncChange[] = []
      let bytes = 0
      let taken = 0
      for (const f of candidates) {
        const change = f.change()
        if (change) {
          const size = Buffer.byteLength(JSON.stringify(change))
          if (changes.length > 0 && bytes + size > maxBytes) break
          bytes += size
          changes.push(change)
        }
        taken++
      }
      const page = candidates.slice(0, taken)
      const hasMore = found.length > limit || taken < candidates.length
      const last = page.at(-1)?.version ?? from
      const next = !reset ? last.toString() : hasMore ? `r${last}` : (last > watermark ? last : watermark).toString()
      return {
        changes,
        cursor: next,
        hasMore,
        reset
      }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' }
  )
}

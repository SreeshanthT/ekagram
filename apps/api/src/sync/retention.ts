import { getTableName, sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { RECORD_ENTITIES } from './registry'

/** How long tombstones and pushed mutation ids are kept (ADR 0004). A device that hasn't synced for
 *  longer gets `reset` on its next pull. */
export const SYNC_RETENTION_DAYS = 30

export interface RetentionResult {
  tombstones: number
  mutations: number
}

/**
 * Deletes tombstones and idempotency records older than the retention window. A tombstone's age is
 * counted from when the server received the delete (`deleted_at`), not from the client's clock. For each user whose
 * tombstones go, it raises their watermark to the highest purged version in the same statement, so a
 * pull can never see the deletion gone without also seeing the watermark that reports it.
 *
 * Several API instances may run this: an advisory lock makes all but one skip the round.
 */
export async function purgeExpiredSyncData(
  db: Db,
  { now = new Date(), retentionDays = SYNC_RETENTION_DAYS }: { now?: Date; retentionDays?: number } = {}
): Promise<RetentionResult | null> {
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000)
  return db.transaction(async (tx) => {
    const lock = await tx.execute<{ locked: boolean }>(
      sql`SELECT pg_try_advisory_xact_lock(hashtextextended('ekagram.sync-retention', 0)) AS locked`
    )
    if (!lock.rows[0]?.locked) return null

    let tombstones = 0
    for (const { table } of Object.values(RECORD_ENTITIES)) {
      const result = await tx.execute<{ purged: string }>(sql`
        WITH purged AS (
          DELETE FROM ${sql.identifier(getTableName(table))} WHERE deleted_at < ${cutoff}
          RETURNING user_id, server_version
        ), marks AS (
          INSERT INTO sync_watermarks (user_id, purged_version)
          SELECT user_id, max(server_version) FROM purged GROUP BY user_id
          ON CONFLICT (user_id) DO UPDATE
            SET purged_version = GREATEST(sync_watermarks.purged_version, excluded.purged_version)
        )
        SELECT count(*) AS purged FROM purged`)
      tombstones += Number(result.rows[0]?.purged ?? 0)
    }

    const mutations = await tx.execute(sql`DELETE FROM sync_mutations WHERE created_at < ${cutoff}`)
    return { tombstones, mutations: mutations.rowCount ?? 0 }
  })
}

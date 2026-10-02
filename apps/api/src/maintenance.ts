import { sql } from 'drizzle-orm'
import type { Tx } from './db/client'

/**
 * Background maintenance (sync retention, account erasure) takes this one transaction-scoped lock:
 * only one job runs at a time across every API instance. They touch the same rows (a deleted
 * account's tombstones), so running them concurrently could deadlock. Returns false if another
 * instance or job holds it: skip this round.
 */
export async function tryMaintenanceLock(tx: Tx): Promise<boolean> {
  const result = await tx.execute<{ locked: boolean }>(
    sql`SELECT pg_try_advisory_xact_lock(hashtextextended('ekagram.maintenance', 0)) AS locked`
  )
  return result.rows[0]?.locked === true
}

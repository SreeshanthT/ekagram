import { ACCOUNT_DELETION_GRACE_DAYS } from '@ekagram/contract/constants'
import { sql } from 'drizzle-orm'
import type { Db } from '../db/client'

const DAY_MS = 24 * 60 * 60 * 1000

/** When an account whose deletion was requested at `requestedAt` is erased. */
export const deletionDue = (requestedAt: Date) => new Date(requestedAt.getTime() + ACCOUNT_DELETION_GRACE_DAYS * DAY_MS)

/**
 * Erases every account whose deletion request is older than the grace period. Deleting the user row
 * removes everything else with it: every table that holds user data references users with ON DELETE
 * CASCADE (sessions, accounts, tasks, projects, focus sessions, filters, settings, devices, sync
 * records). Like sync retention, one API instance runs each round (advisory lock).
 * Returns how many accounts were erased, or null if another instance had the lock.
 */
export async function purgeDeletedAccounts(db: Db, now = new Date()): Promise<number | null> {
  const cutoff = new Date(now.getTime() - ACCOUNT_DELETION_GRACE_DAYS * DAY_MS)
  return db.transaction(async (tx) => {
    const lock = await tx.execute<{ locked: boolean }>(
      sql`SELECT pg_try_advisory_xact_lock(hashtextextended('ekagram.account-deletion', 0)) AS locked`
    )
    if (!lock.rows[0]?.locked) return null
    const deleted = await tx.execute(sql`DELETE FROM users WHERE deletion_requested_at < ${cutoff}`)
    return deleted.rowCount ?? 0
  })
}

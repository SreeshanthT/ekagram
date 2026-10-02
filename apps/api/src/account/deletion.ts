import { ACCOUNT_DELETION_GRACE_DAYS } from '@ekagram/contract/constants'
import { sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { tryMaintenanceLock } from '../maintenance'

const DAY_MS = 24 * 60 * 60 * 1000

/** When an account whose deletion was requested at `requestedAt` is erased. */
export const deletionDue = (requestedAt: Date) => new Date(requestedAt.getTime() + ACCOUNT_DELETION_GRACE_DAYS * DAY_MS)

/**
 * Erases every account whose deletion request is older than the grace period. Deleting the user row
 * removes everything else with it: every table that holds user data references users with ON DELETE
 * CASCADE (sessions, accounts, tasks, projects, focus sessions, filters, settings, devices, sync
 * records). Better Auth's verification rows have no foreign key, so the account's leftovers there
 * (pending password resets hold the user id; email flows hold the address) go explicitly.
 * Returns how many accounts were erased, or null if other maintenance was running (next round).
 */
export async function purgeDeletedAccounts(db: Db, now = new Date()): Promise<number | null> {
  const cutoff = new Date(now.getTime() - ACCOUNT_DELETION_GRACE_DAYS * DAY_MS)
  return db.transaction(async (tx) => {
    if (!(await tryMaintenanceLock(tx))) return null
    const result = await tx.execute(sql`
      WITH due AS (
        SELECT id, email FROM users WHERE deletion_requested_at < ${cutoff} FOR UPDATE
      ), verification_leftovers AS (
        DELETE FROM verifications v USING due
        WHERE v.value = due.id OR position(lower(due.email) IN lower(v.identifier)) > 0
      )
      DELETE FROM users WHERE id IN (SELECT id FROM due)`)
    return result.rowCount ?? 0
  })
}

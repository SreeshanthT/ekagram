import { ACCOUNT_DELETION_GRACE_DAYS } from '@ekagram/contract/constants'
import { eq, sql } from 'drizzle-orm'
import type { Db, Tx } from '../db/client'
import { users } from '../db/schema'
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

/**
 * Schedules an account's erasure (#122): after the grace period, purgeDeletedAccounts erases it.
 * Asking again keeps the first date (it can't postpone it), in one statement, so a concurrent cancel
 * can't be overwritten by a stale read. Used by the person (POST /me/deletion) and by admins (#157).
 * Returns when it was first asked, or null if there's no such account.
 */
export async function scheduleDeletion(db: Db | Tx, userId: string): Promise<Date | null> {
  const [row] = await db
    .update(users)
    .set({ deletionRequestedAt: sql`COALESCE(${users.deletionRequestedAt}, now())` })
    .where(eq(users.id, userId))
    .returning({ requestedAt: users.deletionRequestedAt })
  return row?.requestedAt ?? null
}

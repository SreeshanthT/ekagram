import { and, eq, ne } from 'drizzle-orm'
import type { Db } from '../db/client'
import { users } from '../db/schema'
import { audit } from './audit'

export type GrantOutcome =
  | { result: 'granted' | 'revoked' | 'unchanged'; userId: string }
  | { result: 'not_found' | 'not_verified' | 'suspended' | 'deleting' | 'last_admin' }

/** How the audit log tells a change made from the command line from one by an erased admin. */
export const COMMAND_LINE = 'command line'

/**
 * Gives an account the admin role, or takes it away (#263): how the first admin is made, since the
 * dashboard needs an admin to make one. Recorded in the audit log as done from the command line. The
 * role is checked on every admin request, so it takes effect on the account's next one.
 *
 * Granting needs an account that verified its email (the role goes to whoever owns the address, not
 * to someone who signed up with it first), isn't suspended and isn't being deleted. Revoking the only
 * admin is refused: the dashboard would be left without one.
 */
export async function setAdminRole(db: Db, email: string, admin: boolean): Promise<GrantOutcome> {
  return db.transaction(async (tx) => {
    // Emails are stored lowercased (Better Auth): an exact match, through the unique index.
    const [user] = await tx.select().from(users).where(eq(users.email, email.trim().toLowerCase())).for('update')
    if (!user) return { result: 'not_found' }
    const role = admin ? 'admin' : 'user'
    if (user.role === role) return { result: 'unchanged', userId: user.id }
    if (admin) {
      if (!user.emailVerified) return { result: 'not_verified' }
      if (user.banned) return { result: 'suspended' }
      if (user.deletionRequestedAt) return { result: 'deleting' }
    } else {
      // The other admins, locked so two revokes at once can't both pass.
      const others = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.role, 'admin'), ne(users.id, user.id)))
        .for('update')
      if (others.length === 0) return { result: 'last_admin' }
    }
    await tx.update(users).set({ role, updatedAt: new Date() }).where(eq(users.id, user.id))
    await audit(tx, null, 'user.role', `user:${user.id}`, { role: user.role }, { role, by: COMMAND_LINE })
    return { result: admin ? 'granted' : 'revoked', userId: user.id }
  })
}

import { eq, sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { users } from '../db/schema'
import { audit } from './audit'

export type GrantOutcome =
  { result: 'granted' | 'revoked' | 'unchanged'; userId: string; email: string; role: string } | { result: 'not_found' }

/**
 * Gives an account the admin role, or takes it away (#263): how the first admin is made, since the
 * dashboard needs an admin to make one. By email (any case). Recorded in the audit log as done by the
 * system (no admin acted). The role is checked on every admin request, so it takes effect at once.
 */
export async function setAdminRole(db: Db, email: string, admin: boolean): Promise<GrantOutcome> {
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id, email: users.email, role: users.role })
      .from(users)
      .where(eq(sql`lower(${users.email})`, email.trim().toLowerCase()))
      .for('update')
    if (!user) return { result: 'not_found' }
    const role = admin ? 'admin' : 'user'
    if (user.role === role) return { result: 'unchanged', userId: user.id, email: user.email, role }
    await tx.update(users).set({ role, updatedAt: new Date() }).where(eq(users.id, user.id))
    await audit(tx, null, 'user.role', `user:${user.id}`, { role: user.role }, { role })
    return { result: admin ? 'granted' : 'revoked', userId: user.id, email: user.email, role }
  })
}

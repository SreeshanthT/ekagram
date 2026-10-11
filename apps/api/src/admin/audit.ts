import type { Db, Tx } from '../db/client'
import { adminAuditLog } from '../db/schema'

/**
 * Records an admin action (ADR 0009, #161): who did what to what, and what it replaced. Written in
 * the same transaction as the change, so a change is never without its entry. Targets are
 * `<kind>:<id>[:<detail>]`, e.g. `plan:free`, `user:<id>:projects.active`; an entry about an account
 * (`user:<id>…`) is tied to it, so it's erased with the account (it can hold support notes).
 */
export async function audit(
  tx: Db | Tx,
  /** null: done by the system for an admin who has since been erased (or for no one). */
  actorId: string | null,
  action: string,
  target: string,
  before: unknown = null,
  after: unknown = null
): Promise<void> {
  const subjectUserId = target.startsWith('user:') ? target.split(':')[1] : null
  await tx
    .insert(adminAuditLog)
    .values({ actorId, action, target, subjectUserId, before: before ?? null, after: after ?? null })
}

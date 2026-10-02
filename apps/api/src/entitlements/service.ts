import {
  LIMIT_CATALOG,
  LIMIT_KEYS,
  type EntitlementSource,
  type Entitlements,
  type LimitKey,
  type Limits,
  type LimitValue,
  type Plan,
  type SyncEntity
} from '@ekagram/contract'
import { and, count, eq, gt, isNull, or, sql } from 'drizzle-orm'
import type { Db, Tx } from '../db/client'
import { entitlements, limitOverrides, planLimits, sessions, syncDevices } from '../db/schema'
import { AppError } from '../errors'
import type { SyncEntitlements } from '../sync/push'
import { RECORD_ENTITIES } from '../sync/registry'

// Resolving and enforcing plan limits (#119, ADR 0007). An account's limit for a key is, first match:
//   1. its own override (support), unless expired;
//   2. its plan's value as an admin set it (plan_limits);
//   3. the catalog default for its plan.
// The plan is Pro while an entitlement row says so and its period hasn't ended (a cancelled or past-due
// subscription keeps Pro until then); otherwise free. Limits only stop new records: an account over a
// limit (after a downgrade, or an admin lowering it) keeps, edits and deletes everything it has.

/** How long admins' plan values are cached; this process's own admin writes clear it at once. */
const PLAN_CACHE_MS = 30_000

/** The count limit for creating each entity, from the catalog. */
const LIMIT_FOR_ENTITY = new Map<SyncEntity, LimitKey>(
  LIMIT_KEYS.flatMap((key) => {
    const entity = (LIMIT_CATALOG[key] as { entity?: SyncEntity }).entity
    return entity && LIMIT_CATALOG[key].enforced ? [[entity, key] as const] : []
  })
)

type Handle = Db | Tx

export interface ResolvedLimits {
  plan: Plan
  source: EntitlementSource | null
  periodEnd: Date | null
  limits: Limits
}

export interface EntitlementService extends SyncEntitlements {
  /** The account's plan and every limit in effect for it now. */
  resolve(db: Handle, userId: string): Promise<ResolvedLimits>
  /** Plan, limits, current use and what's over the limit: GET /me/entitlements. */
  describe(db: Handle, userId: string): Promise<Entitlements>
  /** Lets a session sync if it holds one of the account's device slots; otherwise 403 device_limit. */
  checkDevice(db: Db, userId: string, sessionId: string): Promise<void>
  /** Every plan's limit values (admin-set, else default). */
  planValues(db: Handle): Promise<Record<Plan, Limits>>
  /** Forgets cached plan values (after an admin changes them). */
  invalidate(): void
}

function catalogDefaults(): Record<Plan, Limits> {
  const values = { free: {}, pro: {} } as Record<Plan, Limits>
  for (const key of LIMIT_KEYS) {
    values.free[key] = LIMIT_CATALOG[key].defaults.free
    values.pro[key] = LIMIT_CATALOG[key].defaults.pro
  }
  return values
}

const isPlan = (plan: string): plan is Plan => plan === 'free' || plan === 'pro'
const isLimitKey = (key: string): key is LimitKey => Object.hasOwn(LIMIT_CATALOG, key)

export function createEntitlementService({ now = () => new Date() }: { now?: () => Date } = {}): EntitlementService {
  let cached: { at: number; values: Record<Plan, Limits> } | null = null
  /** Limits already resolved in a transaction: a push asks once per new record. */
  const perTransaction = new WeakMap<object, Map<string, ResolvedLimits>>()

  async function planValues(db: Handle): Promise<Record<Plan, Limits>> {
    if (cached && Date.now() - cached.at < PLAN_CACHE_MS) return cached.values
    const values = catalogDefaults()
    for (const row of await db.select().from(planLimits)) {
      // Rows for keys or plans this version doesn't know (a newer deploy wrote them) are ignored.
      if (isPlan(row.plan) && isLimitKey(row.key)) values[row.plan][row.key] = row.value as LimitValue
    }
    cached = { at: Date.now(), values }
    return values
  }

  async function resolve(db: Handle, userId: string): Promise<ResolvedLimits> {
    const at = now()
    const [entitlement] = await db.select().from(entitlements).where(eq(entitlements.userId, userId))
    const pro =
      entitlement?.plan === 'pro' &&
      entitlement.status !== 'expired' &&
      (entitlement.periodEnd === null || entitlement.periodEnd > at)
    const plan: Plan = pro ? 'pro' : 'free'
    const limits = { ...(await planValues(db))[plan] }
    const overrides = await db
      .select()
      .from(limitOverrides)
      .where(
        and(eq(limitOverrides.userId, userId), or(isNull(limitOverrides.expiresAt), gt(limitOverrides.expiresAt, at)))
      )
    for (const row of overrides) if (isLimitKey(row.key)) limits[row.key] = row.value as LimitValue
    return {
      plan,
      source: pro ? (entitlement.source as EntitlementSource) : null,
      periodEnd: pro ? entitlement.periodEnd : null,
      limits
    }
  }

  async function resolveOnce(tx: Tx, userId: string): Promise<ResolvedLimits> {
    let byUser = perTransaction.get(tx)
    if (!byUser) perTransaction.set(tx, (byUser = new Map()))
    let resolved = byUser.get(userId)
    if (!resolved) byUser.set(userId, (resolved = await resolve(tx, userId)))
    return resolved
  }

  async function liveCount(db: Handle, userId: string, entity: SyncEntity): Promise<number> {
    const { table } = RECORD_ENTITIES[entity as keyof typeof RECORD_ENTITIES]
    const [row] = await db
      .select({ n: count() })
      .from(table)
      .where(and(eq(table.userId, userId), isNull(table.deletedAt)))
    return row?.n ?? 0
  }

  /** Sessions holding a device slot: ones that have synced and are still signed in, oldest first. */
  const slotHolders = (userId: string) => and(eq(syncDevices.userId, userId), gt(sessions.expiresAt, now()))

  async function deviceCount(db: Handle, userId: string): Promise<number> {
    const [row] = await db
      .select({ n: count() })
      .from(syncDevices)
      .innerJoin(sessions, eq(sessions.id, syncDevices.sessionId))
      .where(slotHolders(userId))
    return row?.n ?? 0
  }

  return {
    resolve,
    planValues,
    invalidate: () => {
      cached = null
    },

    async canCreate(tx, userId, entity) {
      const key = LIMIT_FOR_ENTITY.get(entity)
      if (!key) return true
      const limit = (await resolveOnce(tx, userId)).limits[key]
      if (typeof limit !== 'number') return true
      return (await liveCount(tx, userId, entity)) < limit
    },

    async checkDevice(db, userId, sessionId) {
      const limit = (await resolve(db, userId)).limits['devices.synced']
      // Recorded even while unlimited, so the order is known if a limit applies later.
      await db.insert(syncDevices).values({ sessionId, userId, firstSyncedAt: now() }).onConflictDoNothing()
      if (typeof limit !== 'number') return
      const [row] = await db
        .select({ ahead: count() })
        .from(syncDevices)
        .innerJoin(sessions, eq(sessions.id, syncDevices.sessionId))
        .where(
          and(
            slotHolders(userId),
            sql`(${syncDevices.firstSyncedAt}, ${syncDevices.sessionId}) <
              (SELECT first_synced_at, session_id FROM sync_devices WHERE session_id = ${sessionId})`
          )
        )
      if ((row?.ahead ?? 0) >= limit) {
        throw new AppError(
          403,
          'device_limit',
          `Your plan syncs ${limit} ${limit === 1 ? 'device' : 'devices'} at a time. Sign out another device to sync this one.`,
          { limit }
        )
      }
    },

    async describe(db, userId) {
      const resolved = await resolve(db, userId)
      const usage: Partial<Record<LimitKey, number>> = { 'devices.synced': await deviceCount(db, userId) }
      for (const [entity, key] of LIMIT_FOR_ENTITY) usage[key] = await liveCount(db, userId, entity)
      const overLimit = (Object.keys(usage) as LimitKey[]).filter((key) => {
        const limit = resolved.limits[key]
        return typeof limit === 'number' && usage[key]! > limit
      })
      return {
        plan: resolved.plan,
        source: resolved.source,
        periodEnd: resolved.periodEnd?.toISOString() ?? null,
        limits: resolved.limits,
        usage,
        overLimit
      }
    }
  }
}

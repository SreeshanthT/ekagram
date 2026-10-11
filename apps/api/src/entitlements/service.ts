import {
  DEVICE_IDLE_DAYS,
  ENTITY_LIMITS,
  entitlementSourceSchema,
  type EntitlementSource,
  LIMIT_CATALOG,
  LIMIT_KEYS,
  type Entitlements,
  type LimitKey,
  type Limits,
  type LimitValue,
  type Plan,
  type SyncEntity
} from '@ekagram/contract'
import { aiRequestsThisMonth } from '../ai/usage'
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
const LIMIT_FOR_ENTITY = new Map(Object.entries(ENTITY_LIMITS) as [SyncEntity, LimitKey][])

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
  /** For REST creates, after inserting or reviving a record: 403 limit_reached (rolling the transaction
   *  back) if that took the account past its limit. The insert holds the user's sync lock (the version
   *  trigger takes it), so concurrent creates are counted one after the other. */
  assertWithinLimit(tx: Tx, userId: string, entity: SyncEntity): Promise<void>
  /** Lets a session sync if it holds one of the account's device slots; otherwise 403 device_limit. */
  checkDevice(db: Db, userId: string, sessionId: string): Promise<void>
  /** Every plan's limit values (admin-set, else default). */
  planValues(db: Handle): Promise<Record<Plan, Limits>>
  /** The account's plan now; signed out (null) is free. */
  planOf(db: Handle, userId: string | null): Promise<Plan>
  /** One limit for the account now (its override, else its plan's); signed out (null): the free plan's. */
  limitOf<K extends LimitKey>(db: Handle, userId: string | null, key: K): Promise<Limits[K]>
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

/** Whether an entitlement row gives Pro at `at`: until its period ends, even if cancelled or past due. */
export function hasPro(row: { plan: string; status: string; periodEnd: Date | null } | undefined, at: Date) {
  return row?.plan === 'pro' && row.status !== 'expired' && (row.periodEnd === null || row.periodEnd > at)
}

export const limitReached = (key: LimitKey, limit: number) =>
  new AppError(403, 'limit_reached', `Your plan allows ${limit} of these. Delete one or upgrade to add more.`, {
    limit: key,
    max: limit
  })
const isLimitKey = (key: string): key is LimitKey => Object.hasOwn(LIMIT_CATALOG, key)

const DAY_MS = 24 * 60 * 60 * 1000
/** How often a device in use has its last sync written down (any shorter than the idle window works). */
const LAST_SYNCED_REFRESH_MS = 60 * 60 * 1000

export function createEntitlementService({ now = () => new Date() }: { now?: () => Date } = {}): EntitlementService {
  let cached: { at: number; values: Record<Plan, Limits> } | null = null
  /** Bumped by invalidate(): a read that started before it must not refill the cache with old values. */
  let generation = 0
  /** Per push transaction: the resolved limits, and live counts kept current as the push applies. */
  const perTransaction = new WeakMap<object, { limits: Map<string, ResolvedLimits>; counts: Map<string, number> }>()
  const scope = (tx: Tx) => {
    let s = perTransaction.get(tx)
    if (!s) perTransaction.set(tx, (s = { limits: new Map(), counts: new Map() }))
    return s
  }

  async function planValues(db: Handle): Promise<Record<Plan, Limits>> {
    if (cached && Date.now() - cached.at < PLAN_CACHE_MS) return cached.values
    const started = generation
    const values = catalogDefaults()
    for (const row of await db.select().from(planLimits)) {
      // Rows for keys or plans this version doesn't know (a newer deploy wrote them) are ignored.
      if (isPlan(row.plan) && isLimitKey(row.key)) values[row.plan][row.key] = row.value as LimitValue
    }
    if (started === generation) cached = { at: Date.now(), values }
    return values
  }

  async function resolve(db: Handle, userId: string): Promise<ResolvedLimits> {
    const at = now()
    const [entitlement] = await db.select().from(entitlements).where(eq(entitlements.userId, userId))
    const pro = hasPro(entitlement, at)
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
      source: pro ? (entitlementSourceSchema.safeParse(entitlement!.source).data ?? null) : null,
      periodEnd: pro ? entitlement!.periodEnd : null,
      limits
    }
  }

  async function resolveOnce(tx: Tx, userId: string): Promise<ResolvedLimits> {
    const { limits } = scope(tx)
    let resolved = limits.get(userId)
    if (!resolved) limits.set(userId, (resolved = await resolve(tx, userId)))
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

  /** Devices holding one of the account's sync places: signed in, and let through to sync within the
   *  idle window (#243). One waiting for a place holds none. */
  const slotHolders = (userId: string, at = now()) =>
    and(
      eq(syncDevices.userId, userId),
      gt(sessions.expiresAt, at),
      gt(syncDevices.lastSyncedAt, new Date(at.getTime() - DEVICE_IDLE_DAYS * DAY_MS))
    )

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
    async planOf(db, userId) {
      if (!userId) return 'free'
      const [entitlement] = await db.select().from(entitlements).where(eq(entitlements.userId, userId))
      return hasPro(entitlement, now()) ? 'pro' : 'free'
    },
    async limitOf(db, userId, key) {
      return userId ? (await resolve(db, userId)).limits[key] : (await planValues(db)).free[key]
    },
    invalidate: () => {
      generation++
      cached = null
    },

    async canCreate(tx, userId, entity) {
      const key = LIMIT_FOR_ENTITY.get(entity)
      if (!key) return true
      const limit = (await resolveOnce(tx, userId)).limits[key]
      if (typeof limit !== 'number') return true
      // Counted once per push; liveChanged keeps it current as records are added and deleted.
      const { counts } = scope(tx)
      const countKey = `${userId}\u0000${entity}`
      let n = counts.get(countKey)
      if (n === undefined) counts.set(countKey, (n = await liveCount(tx, userId, entity)))
      return n < limit
    },

    liveChanged(tx, userId, entity, delta) {
      const { counts } = scope(tx)
      const countKey = `${userId}\u0000${entity}`
      const n = counts.get(countKey)
      if (n !== undefined) counts.set(countKey, n + delta)
    },

    async assertWithinLimit(tx, userId, entity) {
      const key = LIMIT_FOR_ENTITY.get(entity)
      if (!key) return
      const limit = (await resolve(tx, userId)).limits[key]
      if (typeof limit === 'number' && (await liveCount(tx, userId, entity)) > limit) throw limitReached(key, limit)
    },

    async checkDevice(db, userId, sessionId) {
      // Recorded on its first attempt, even while unlimited, so the order is known if a limit applies
      // later. A device holding no place (new, waiting, or back after the idle window, #243) joins the
      // back of the line on every attempt: a place that frees goes to whichever device tries first,
      // and one waiting never jumps ahead of the devices in use. Its last sync is written only once
      // it's let through.
      const at = now()
      const [known] = await db
        .select({ last: syncDevices.lastSyncedAt })
        .from(syncDevices)
        .where(eq(syncDevices.sessionId, sessionId))
      const holding = !!known?.last && known.last.getTime() > at.getTime() - DEVICE_IDLE_DAYS * DAY_MS
      if (!known) {
        await db.insert(syncDevices).values({ sessionId, userId, firstSyncedAt: at }).onConflictDoNothing()
      } else if (!holding) {
        await db
          .update(syncDevices)
          .set({ firstSyncedAt: at, lastSyncedAt: null })
          .where(eq(syncDevices.sessionId, sessionId))
      }
      const synced = async () => {
        // Kept current, but written at most hourly rather than on every sync.
        if (holding && known!.last!.getTime() > at.getTime() - LAST_SYNCED_REFRESH_MS) return
        await db.update(syncDevices).set({ lastSyncedAt: at }).where(eq(syncDevices.sessionId, sessionId))
      }

      const limit = (await resolve(db, userId)).limits['devices.synced']
      if (typeof limit !== 'number') return synced()
      const [row] = await db
        .select({ ahead: count() })
        .from(syncDevices)
        .innerJoin(sessions, eq(sessions.id, syncDevices.sessionId))
        .where(
          and(
            slotHolders(userId, at),
            sql`(${syncDevices.firstSyncedAt}, ${syncDevices.sessionId}) <
              (SELECT first_synced_at, session_id FROM sync_devices WHERE session_id = ${sessionId})`
          )
        )
      if ((row?.ahead ?? 0) >= limit) {
        throw new AppError(
          403,
          'device_limit',
          `Your plan syncs ${limit} ${limit === 1 ? 'device' : 'devices'} at a time. Sign out another device, or wait for one unused for ${DEVICE_IDLE_DAYS} days to stop counting, to sync this one.`,
          { limit }
        )
      }
      await synced()
    },

    async describe(db, userId) {
      const resolved = await resolve(db, userId)
      const usage: Partial<Record<LimitKey, number>> = { 'devices.synced': await deviceCount(db, userId) }
      for (const [entity, key] of LIMIT_FOR_ENTITY) usage[key] = await liveCount(db, userId, entity)
      usage['ai.requestsPerMonth'] = await aiRequestsThisMonth(db, userId, now())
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

import { randomUUID } from 'node:crypto'
import { and, count, eq, gte, lt, ne, sql } from 'drizzle-orm'
import type { Db, Tx } from '../db/client'
import { aiUsage } from '../db/schema'
import { AppError } from '../errors'
import type { EntitlementService } from '../entitlements/service'
import type { AiResult } from './gateway'
import { costMicros } from './pricing'

// Metering and quotas for AI (#147): every request is a row in ai_usage, and the plan's
// ai.requestsPerMonth limit counts this calendar month's (UTC) requests that didn't fail.

const monthStart = (at: Date) => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1))

/** A request still `pending` after this long was lost (the server stopped mid-answer). */
const LOST_AFTER_MS = 15 * 60_000

/** Requests this month that count towards the quota (failed ones don't). */
export async function aiRequestsThisMonth(db: Db | Tx, userId: string, at: Date): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(aiUsage)
    .where(and(eq(aiUsage.userId, userId), gte(aiUsage.createdAt, monthStart(at)), ne(aiUsage.status, 'error')))
  return row?.n ?? 0
}

/** This month's AI requests on the account's plan: used, and the limit (null: unlimited). */
export async function aiQuota(db: Db | Tx, entitlements: EntitlementService, userId: string, at: Date) {
  const [resolved, used] = await Promise.all([entitlements.resolve(db, userId), aiRequestsThisMonth(db, userId, at)])
  const limit = resolved.limits['ai.requestsPerMonth']
  return { plan: resolved.plan, used, limit: typeof limit === 'number' ? limit : null }
}

/**
 * Takes a place in the month's quota for one request, or refuses with 403 limit_reached. One at a time
 * per account, so two requests at once can't both take the last place.
 */
export async function reserveAiRequest(
  db: Db,
  entitlements: EntitlementService,
  userId: string,
  feature: string,
  at: Date
): Promise<string> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'ekagram.ai:' + userId}, 0))`)
    // Requests lost when the server stopped give their places back.
    await tx
      .update(aiUsage)
      .set({ status: 'error' })
      .where(
        and(
          eq(aiUsage.userId, userId),
          eq(aiUsage.status, 'pending'),
          lt(aiUsage.createdAt, new Date(at.getTime() - LOST_AFTER_MS))
        )
      )
    const { used, limit } = await aiQuota(tx, entitlements, userId, at)
    if (limit !== null && used >= limit) {
      throw new AppError(
        403,
        'limit_reached',
        `Your plan includes ${limit} AI ${limit === 1 ? 'request' : 'requests'} a month, and they’re used up. More come next month.`,
        { limit: 'ai.requestsPerMonth', max: limit }
      )
    }
    const id = randomUUID()
    await tx.insert(aiUsage).values({ id, userId, feature, status: 'pending', createdAt: at })
    return id
  })
}

/** Records how a request ended. */
export async function finishAiRequest(
  db: Db,
  id: string,
  outcome: { status: 'ok' | 'partial' | 'error' | 'cancelled'; result?: AiResult; latencyMs: number }
) {
  const { result } = outcome
  await db
    .update(aiUsage)
    .set({
      status: outcome.status,
      latencyMs: outcome.latencyMs,
      ...(result
        ? {
            provider: result.provider,
            model: result.model,
            inputTokens: result.usage.inputTokens,
            outputTokens: result.usage.outputTokens,
            costMicros: costMicros(result.provider, result.model, result.usage)
          }
        : {})
    })
    .where(eq(aiUsage.id, id))
}

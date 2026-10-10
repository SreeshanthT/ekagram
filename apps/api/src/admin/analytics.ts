import { addDaysToIso } from '@ekagram/core'
import { sql } from 'drizzle-orm'
import type { Db } from '../db/client'

// Product analytics for the admin dashboard (#161): counts by day, never anything about one person.
// Days are UTC dates; `from` and `to` are both included.

export interface AnalyticsDay {
  day: string
  activeUsers: number
  signUps: number
  focusSessions: number
  focusMinutes: number
  aiRequests: number
  aiCostMicros: number
}

export interface Analytics {
  from: string
  to: string
  days: AnalyticsDay[]
  totals: {
    /** Accounts used at least once in the range. */
    activeUsers: number
    /** Accounts used in the 30 days ending `to`. */
    monthlyActiveUsers: number
    signUps: number
    focusSessions: number
    focusMinutes: number
    aiRequests: number
    aiCostMicros: number
    /** Accounts on Pro now, by where it comes from (razorpay, play, comp). Not a count of when
     *  each began: an account's entitlement is one row, updated in place, so its history isn't
     *  kept there (billing events, with v0.12.0, will give conversions over time). */
    proAccounts: Record<string, number>
  }
}

type Rows<T> = { rows: T[] }

export async function analytics(db: Db, from: string, to: string): Promise<Analytics> {
  const start = new Date(`${from}T00:00:00Z`)
  const end = new Date(`${addDaysToIso(to, 1)}T00:00:00Z`)
  const monthStart = addDaysToIso(to, -29)

  // Each one an indexed range scan, grouped by day; they're independent, so all at once.
  const [active, signUps, focus, ai, pro, totals] = await Promise.all([
    db.execute(sql`
      SELECT day::text AS day, count(*)::int AS n FROM user_activity_days
      WHERE day >= ${from}::date AND day <= ${to}::date GROUP BY day`) as Promise<Rows<{ day: string; n: number }>>,
    db.execute(sql`
      SELECT (created_at AT TIME ZONE 'UTC')::date::text AS day, count(*)::int AS n FROM users
      WHERE created_at >= ${start} AND created_at < ${end} GROUP BY 1`) as Promise<Rows<{ day: string; n: number }>>,
    db.execute(sql`
      SELECT (started_at AT TIME ZONE 'UTC')::date::text AS day, count(*)::int AS n,
        coalesce(sum(duration_seconds), 0)::bigint AS seconds
      FROM focus_sessions
      WHERE started_at >= ${start} AND started_at < ${end} AND deleted_at IS NULL GROUP BY 1`) as Promise<
      Rows<{ day: string; n: number; seconds: string | number }>
    >,
    db.execute(sql`
      SELECT (created_at AT TIME ZONE 'UTC')::date::text AS day, count(*)::int AS n,
        coalesce(sum(cost_micros), 0)::bigint AS cost
      FROM ai_usage
      WHERE created_at >= ${start} AND created_at < ${end} AND status IN ('ok', 'partial') GROUP BY 1`) as Promise<
      Rows<{ day: string; n: number; cost: string | number }>
    >,
    db.execute(sql`
      SELECT source, count(*)::int AS n FROM entitlements
      WHERE plan = 'pro' AND status = 'active' AND (period_end IS NULL OR period_end > now())
      GROUP BY source`) as Promise<Rows<{ source: string; n: number }>>,
    db.execute(sql`
      SELECT
        (SELECT count(DISTINCT user_id)::int FROM user_activity_days WHERE day >= ${from}::date AND day <= ${to}::date) AS active,
        (SELECT count(DISTINCT user_id)::int FROM user_activity_days WHERE day >= ${monthStart}::date AND day <= ${to}::date) AS monthly`) as Promise<
      Rows<{ active: number; monthly: number }>
    >
  ])

  const byDay = <T extends { day: string }>(rows: T[]) => new Map(rows.map((r) => [r.day, r]))
  const activeBy = byDay(active.rows)
  const signUpsBy = byDay(signUps.rows)
  const focusBy = byDay(focus.rows)
  const aiBy = byDay(ai.rows)

  const days: AnalyticsDay[] = []
  for (let day = from; day <= to; day = addDaysToIso(day, 1)) {
    const f = focusBy.get(day)
    const a = aiBy.get(day)
    days.push({
      day,
      activeUsers: activeBy.get(day)?.n ?? 0,
      signUps: signUpsBy.get(day)?.n ?? 0,
      focusSessions: f?.n ?? 0,
      focusMinutes: Math.round(Number(f?.seconds ?? 0) / 60),
      aiRequests: a?.n ?? 0,
      aiCostMicros: Number(a?.cost ?? 0)
    })
  }
  const sum = (key: keyof Omit<AnalyticsDay, 'day'>) => days.reduce((total, d) => total + d[key], 0)
  return {
    from,
    to,
    days,
    totals: {
      activeUsers: totals.rows[0]?.active ?? 0,
      monthlyActiveUsers: totals.rows[0]?.monthly ?? 0,
      signUps: sum('signUps'),
      focusSessions: sum('focusSessions'),
      focusMinutes: Math.round(focus.rows.reduce((total, r) => total + Number(r.seconds), 0) / 60),
      aiRequests: sum('aiRequests'),
      aiCostMicros: sum('aiCostMicros'),
      proAccounts: Object.fromEntries(pro.rows.map((r) => [r.source, r.n]))
    }
  }
}

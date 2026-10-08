// Abuse protection for AI (#151): besides the monthly quota, a burst limit per account, so a script
// (or a stuck client) can't fire requests back to back and run up the providers' shared rate limits.
// Kept in memory: with several instances the effective limit is that many times higher, like the IP
// limits in src/security.ts.

export interface BurstLimit {
  max: number
  windowMs: number
}

export const AI_BURST: BurstLimit = { max: 10, windowMs: 60_000 }

/** Whether an account may make another request now (and counts it if so); `retryAfterMs` if not. */
export function createBurstLimiter({ max, windowMs }: BurstLimit, now: () => number = Date.now) {
  const recent = new Map<string, number[]>()
  let lastSweep = 0
  return (key: string): { ok: true } | { ok: false; retryAfterMs: number } => {
    const at = now()
    const times = (recent.get(key) ?? []).filter((t) => t > at - windowMs)
    if (times.length >= max) {
      recent.set(key, times)
      return { ok: false, retryAfterMs: times[0] + windowMs - at }
    }
    times.push(at)
    recent.set(key, times)
    // Forget accounts that have gone quiet, so the map doesn't grow without end.
    if (recent.size > 10_000 && at - lastSweep > windowMs) {
      lastSweep = at
      for (const [k, v] of recent) if (v.every((t) => t <= at - windowMs)) recent.delete(k)
    }
    return { ok: true }
  }
}

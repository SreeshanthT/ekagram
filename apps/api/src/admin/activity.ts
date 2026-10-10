import type { Db } from '../db/client'
import { userActivityDays } from '../db/schema'

/**
 * Notes that an account was used today (#161), for daily and monthly active counts: one row per
 * account per day, written at most once a day per instance (an in-memory set, reset each day; a row
 * already there is left alone). Never in the way of the request it came from: it's fire-and-forget,
 * and a failure is only reported.
 */
export function createActivityRecorder(db: Db, onError: (err: unknown) => void, now = () => new Date()) {
  let day = ''
  let seen = new Set<string>()
  return (userId: string): void => {
    const today = now().toISOString().slice(0, 10)
    if (today !== day) {
      day = today
      seen = new Set()
    }
    if (seen.has(userId)) return
    seen.add(userId)
    db.insert(userActivityDays)
      .values({ userId, day: today })
      .onConflictDoNothing()
      .catch((err: unknown) => {
        // Tried again on the account's next request.
        seen.delete(userId)
        onError(err)
      })
  }
}

// When to read an account's plan again after the server refused a new record for a plan limit (#140),
// shared by the desktop and the web app.

/** After a refusal, the plan is read again this long after the last read at the earliest: soon
 *  enough that Settings doesn't show use from before the refusal, never often enough to loop. */
export const REFUSAL_RECHECK_MS = 5_000

export interface RefusalRecheckOptions {
  /** When the plan was last read (ms since the epoch; 0 if never). */
  lastReadAt(): number
  /** A read already under way, if any: it may have started before the refusal, so it doesn't count. */
  inFlight(): Promise<unknown> | null
  /** Reads the plan (and acts on it). */
  read(): unknown
  setTimer?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
}

/**
 * Schedules one plan read after refusals: refusals that come together share it, and it waits until
 * REFUSAL_RECHECK_MS after the last read, and for any read under way, so it sees the refusal's effect.
 * With current numbers there's no room, so nothing is sent again: a refusal can't turn into a loop.
 */
export function createRefusalRecheck({
  lastReadAt,
  inFlight,
  read,
  setTimer = (callback, ms) => setTimeout(callback, ms),
  clearTimer = (timer) => clearTimeout(timer)
}: RefusalRecheckOptions) {
  let timer: ReturnType<typeof setTimeout> | null = null
  let cancelled = 0
  return {
    schedule(): void {
      if (timer) return
      const wait = Math.max(0, lastReadAt() + REFUSAL_RECHECK_MS - Date.now())
      const generation = cancelled
      timer = setTimer(() => {
        timer = null
        void Promise.resolve(inFlight())
          .catch(() => {})
          .then(() => {
            if (generation === cancelled) read()
          })
      }, wait)
    },
    /** Drops a read not yet made (signing out, shutting down). */
    cancel(): void {
      cancelled++
      if (timer) clearTimer(timer)
      timer = null
    }
  }
}

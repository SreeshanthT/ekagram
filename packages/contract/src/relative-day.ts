// Days as people say them (#229): "tomorrow", "friday", "next monday", "in 3 days", "in 2 weeks".
// The assistant writes these as said, and the app works out the date - small local models often
// get weekday arithmetic wrong, this doesn't. Exposed as `@ekagram/contract/relative-day`: no zod,
// so UI bundles can use it. Keep this module free of runtime imports.

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

/** What the assistant may write for a day besides YYYY-MM-DD. */
export const RELATIVE_DAY_PATTERN =
  /^(today|tomorrow|(?:(?:next|this|on) )?(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)|in (\d{1,3}) (days?|weeks?))$/i

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/**
 * The date a day phrase means, from `today` (YYYY-MM-DD); a date stays as it is; null for anything
 * else. A weekday is the next one after today ("monday" on a Monday is a week on): what people mean
 * when they say it to plan something.
 */
export function resolveRelativeDay(phrase: string, today: string): string | null {
  const value = phrase.trim().toLowerCase()
  if (ISO_DATE.test(value)) return value
  const match = RELATIVE_DAY_PATTERN.exec(value)
  if (!match) return null
  if (value === 'today') return today
  if (value === 'tomorrow') return addDays(today, 1)
  if (match[2]) return addDays(today, Number(match[2]) * (match[3].startsWith('week') ? 7 : 1))
  const weekday = WEEKDAYS.indexOf(value.split(' ').at(-1)!)
  const current = new Date(`${today}T00:00:00Z`).getUTCDay()
  return addDays(today, (weekday - current + 7) % 7 || 7)
}

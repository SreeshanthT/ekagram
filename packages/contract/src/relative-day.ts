// Days as people say them (#229): "tomorrow", "friday", "next monday", "in 3 days", "in 2 weeks",
// "oct 20", "20th of october", "december 25 2027", or a date. The assistant copies the person's own
// words for a day and the app works out the date: small local models often get date arithmetic
// wrong, this doesn't. Exposed as `@ekagram/contract/relative-day`: no zod, so UI bundles can use it.
// Keep this module free of runtime imports.

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** The longest day phrase the assistant may write. */
export const DAY_PHRASE_MAX_LENGTH = 40

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

const pad = (n: number) => String(n).padStart(2, '0')

/** A real calendar date, or null. */
function dateOf(year: number, month: number, day: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day))
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day
    ? `${year}-${pad(month)}-${pad(day)}`
    : null
}

const monthIndex = (word: string) => {
  const i = MONTHS.indexOf(word.slice(0, 3))
  return i >= 0 &&
    (word.length === 3 ||
      'january february march april may june july august september october november december'
        .split(' ')
        [i].startsWith(word.replace(/\.$/, '')))
    ? i + 1
    : 0
}

/**
 * The date a day phrase means, from `today` (YYYY-MM-DD), or null if it isn't one. A weekday is the
 * next one after today ("monday" on a Monday is a week on); a month and day without a year is the
 * next time that date comes round (today included).
 */
export function resolveRelativeDay(phrase: string, today: string): string | null {
  const value = phrase
    .trim()
    .toLowerCase()
    .replace(/[,]/g, ' ')
    .replace(/^(on|by|due|for)\s+/, '')
    .replace(/\s+/g, ' ')
  if (!value || value.length > DAY_PHRASE_MAX_LENGTH) return null

  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (m) return dateOf(+m[1], +m[2], +m[3])
  if (value === 'today' || value === 'tonight') return today
  if (value === 'tomorrow') return addDays(today, 1)
  if (value === 'day after tomorrow' || value === 'the day after tomorrow') return addDays(today, 2)

  m = /^in (\d{1,3}|a|an|one|two|three) (day|days|week|weeks)$/.exec(value)
  if (m) {
    const n = { a: 1, an: 1, one: 1, two: 2, three: 3 }[m[1]] ?? Number(m[1])
    return addDays(today, n * (m[2].startsWith('week') ? 7 : 1))
  }
  if (value === 'next week') return addDays(today, 7)

  // Whole words only ("mon" or "monday", never "month").
  m =
    /^(?:(?:next|this|coming|the coming) )?(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|sday|urday|rsday)?$/.exec(
      value
    )
  if (m) {
    const weekday = WEEKDAYS.findIndex((d) => d.startsWith(m![1].slice(0, 3)))
    const current = new Date(`${today}T00:00:00Z`).getUTCDay()
    return addDays(today, (weekday - current + 7) % 7 || 7)
  }

  // "oct 20", "october 20th", "20 oct", "20th of october", each with an optional year.
  m =
    /^([a-z]+\.?) (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/.exec(value) ??
    /^(\d{1,2})(?:st|nd|rd|th)?(?: of)? ([a-z]+\.?)(?: (\d{4}))?$/.exec(value)
  if (m) {
    const [word, day] = /^\d/.test(m[1]) ? [m[2], +m[1]] : [m[1], +m[2]]
    const month = monthIndex(word)
    if (!month) return null
    const thisYear = +today.slice(0, 4)
    if (m[3]) return dateOf(+m[3], month, day)
    const date = dateOf(thisYear, month, day)
    if (!date) return null
    return date >= today ? date : dateOf(thisYear + 1, month, day)
  }
  return null
}

/** The longest time of day the assistant may write. */
export const CLOCK_TIME_MAX_LENGTH = 12

/** A time of day as people write it ("17:30", "5pm", "5:30 pm", "noon", "midnight") as "HH:mm", or
 *  null if it isn't one. */
export function parseClockTime(phrase: string): string | null {
  const value = phrase.trim().toLowerCase().replace(/\s+/g, ' ').replace(/^at /, '')
  if (value === 'noon' || value === 'midday') return '12:00'
  if (value === 'midnight') return '00:00'
  const m = /^(\d{1,2})(?:[:.](\d{2}))?(?: ?(am|pm|a\.m\.|p\.m\.))?$/.exec(value)
  if (!m) return null
  let hour = Number(m[1])
  const minute = m[2] ? Number(m[2]) : 0
  const meridiem = m[3]?.replace(/\./g, '')
  if (minute > 59) return null
  if (meridiem) {
    if (hour < 1 || hour > 12) return null
    hour = (hour % 12) + (meridiem === 'pm' ? 12 : 0)
  } else if (hour > 23 || (!m[2] && value.length > 2)) {
    return null
  }
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

// Wall-clock time in an IANA time zone, and the instants it stands for (#142). No time-zone library:
// the runtime's Intl data (full ICU in every supported browser and in Node) has the zone rules.
//
// Wall times here are local date-times to the minute, "YYYY-MM-DDTHH:mm", as events keep them.

const MINUTE = 60_000
const DAY = 86_400_000

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    })
    formatters.set(timeZone, f)
  }
  return f
}

/** The wall-clock fields at an instant in a zone. */
function fieldsAt(ms: number, timeZone: string) {
  const out: Record<string, number> = {}
  for (const part of formatter(timeZone).formatToParts(new Date(ms))) {
    if (part.type !== 'literal') out[part.type] = Number(part.value)
  }
  return { year: out.year, month: out.month, day: out.day, hour: out.hour, minute: out.minute, second: out.second }
}

/** How far the zone is ahead of UTC at an instant, in minutes (e.g. 60 for London in summer). */
export function zoneOffsetMinutes(ms: number, timeZone: string): number {
  const f = fieldsAt(ms, timeZone)
  const asUtc = Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute, f.second)
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / MINUTE)
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

/** The wall time at an instant in a zone, to the minute. */
export function instantToWallTime(ms: number, timeZone: string): string {
  const f = fieldsAt(ms, timeZone)
  return `${pad(f.year, 4)}-${pad(f.month)}-${pad(f.day)}T${pad(f.hour)}:${pad(f.minute)}`
}

/** The wall time as if it were UTC, in ms: plain calendar arithmetic, no zone involved. */
export function wallTimeToUtcFields(wall: string): number {
  const [date, time = '00:00'] = wall.split('T')
  const [y, m, d] = date.split('-').map(Number)
  const [h, min] = time.split(':').map(Number)
  return Date.UTC(y, m - 1, d, h, min)
}

/** The wall time for a UTC-fields value made by wallTimeToUtcFields (and arithmetic on it). */
export function utcFieldsToWallTime(ms: number): string {
  const d = new Date(ms)
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}

/**
 * The instant a wall time stands for in a zone. As RFC 5545 has it: a time that doesn't exist (the
 * clocks jump past it in spring) is read with the offset from before the jump, so it lands as far
 * after the jump as it was into the gap (02:30 in a 02:00→03:00 jump is 03:30); a time that happens
 * twice (the clocks go back in autumn) is the first of the two.
 */
export function wallTimeToInstant(wall: string, timeZone: string): number {
  const asUtc = wallTimeToUtcFields(wall)
  const before = zoneOffsetMinutes(asUtc - DAY, timeZone)
  const after = zoneOffsetMinutes(asUtc + DAY, timeZone)
  const candidates = [...new Set([asUtc - before * MINUTE, asUtc - after * MINUTE])].filter(
    (ms) => instantToWallTime(ms, timeZone) === wall.slice(0, 16)
  )
  if (candidates.length > 0) return Math.min(...candidates)
  return asUtc - before * MINUTE
}

/** Local midnight of a date (YYYY-MM-DD) in a zone, as an instant (where midnight is skipped, the
 *  first moment of the day). */
export function dateStartInstant(date: string, timeZone: string): number {
  return wallTimeToInstant(`${date}T00:00`, timeZone)
}

import { z } from 'zod'
import { HEX_COLOR_PATTERN } from './constants'

// Field-level schemas reused across entities. These are the single source of truth for the
// bounds every client and the API enforce - never re-declare a limit locally.

export const idSchema = z.string().trim().min(1).max(200)

/** A real ISO calendar date, "YYYY-MM-DD" (2026-02-30 and 2027-02-29 are rejected). */
export const isoDateSchema = z.iso.date({ error: 'must be a real calendar date (YYYY-MM-DD)' })

/** ISO 8601 date-time with a timezone offset, e.g. 2026-01-14T09:00:00.000Z. */
export const isoDateTimeSchema = z.iso.datetime({ offset: true, error: 'must be an ISO 8601 date-time' })

export const tagSchema = z.string().trim().min(1).max(50)

/** Last-modified timestamp (ISO 8601), stamped by storage on every write - never accepted from
 *  client input. Sync resolves conflicting edits by it (last write wins, ADR 0004). */
export const updatedAtSchema = z.string()

export const hexColorSchema = z.string().regex(HEX_COLOR_PATTERN, 'must be a 6-digit hex color')

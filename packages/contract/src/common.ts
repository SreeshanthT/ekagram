import { z } from 'zod'

// Field-level schemas reused across entities. These are the single source of truth for the
// bounds every client and the API enforce - never re-declare a limit locally.

export const idSchema = z.string().trim().min(1).max(200)

/** ISO calendar date, "YYYY-MM-DD". */
export const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be an ISO date (YYYY-MM-DD)')

export const tagSchema = z.string().trim().min(1).max(50)

export const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a 6-digit hex color')

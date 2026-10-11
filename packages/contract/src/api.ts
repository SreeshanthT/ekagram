import { z } from 'zod'

/** Machine-readable error codes returned by the API. Clients branch on `code`, never on `message`. */
export const apiErrorCodeSchema = z.enum([
  'bad_request',
  'validation_failed',
  'unauthorized',
  'forbidden',
  'not_found',
  'method_not_allowed',
  'conflict',
  'payload_too_large',
  'unsupported_media_type',
  'rate_limited',
  /** The account's plan doesn't allow another record of this kind (#119); details.limit names it. */
  'limit_reached',
  /** This device is over the account's synced-devices limit (#119): it is signed in but can't sync. */
  'device_limit',
  /** AI needs the account's consent first (#151), or again (what it agreed to changed). */
  'consent_required',
  /** A sensitive admin action needs the admin's password confirmed recently (#153): POST /admin/step-up. */
  'step_up_required',
  /** This needs Pro (#154: a Pro catalog item's file); the app can offer the upgrade. */
  'pro_required',
  'unavailable',
  'internal'
])
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>

/** The body of every non-2xx API response. */
export const apiErrorSchema = z.object({
  error: z.object({
    code: apiErrorCodeSchema,
    /** Human-readable summary, safe to show; never contains internals. */
    message: z.string(),
    /** Code-specific extra data, e.g. the failing fields for `validation_failed`. */
    details: z.unknown().optional(),
    /** Matches the `x-request-id` response header, for support and log correlation. */
    requestId: z.string().optional()
  })
})
export type ApiError = z.infer<typeof apiErrorSchema>

/** `details` for `validation_failed`: one entry per failing field. */
export const validationIssueSchema = z.object({
  /** Where the problem is, for display: the request part, then the field path, e.g. `body.title`. */
  path: z.string(),
  /** The same location as exact segments (`['body', 'subtasks', 0, 'title']`); use these to map an
   *  issue back to a field, since keys may themselves contain `.`. */
  segments: z.array(z.union([z.string(), z.number()])),
  message: z.string()
})
export type ValidationIssue = z.infer<typeof validationIssueSchema>

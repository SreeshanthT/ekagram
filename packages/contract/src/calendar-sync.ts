import { z } from 'zod'
import type { AccountFailure } from './device-account'

// Google Calendar sync (#146), run by the server for every signed-in app. These are the account's view
// of it: whether it's connected, how it's going, and starting or ending the connection.

/** `reauth`: Google refused the stored permission (revoked, or expired); connecting again fixes it.
 *  `error`: the last sync failed for another reason; it's retried. */
export const calendarSyncStatusSchema = z.enum(['ok', 'error', 'reauth'])
export type CalendarSyncStatus = z.infer<typeof calendarSyncStatusSchema>

export const calendarConnectionSchema = z.object({
  /** Whether this server can connect to Google Calendar at all (it has Google credentials). */
  available: z.boolean(),
  connected: z.boolean(),
  /** The Google account connected. */
  email: z.string().nullable(),
  status: calendarSyncStatusSchema.nullable(),
  lastSyncedAt: z.string().nullable(),
  /** What went wrong last, in words safe to show. */
  lastError: z.string().nullable(),
  /** Google events that couldn't be brought in (a repeat Ekagram can't express, say). */
  skipped: z.number().int().min(0)
})
export type CalendarConnection = z.infer<typeof calendarConnectionSchema>

export const calendarConnectSchema = z.object({
  /** Where Google's answer is handed back: a page of the web app (a trusted origin), or the desktop's
   *  loopback listener (http://127.0.0.1:<port>/...). It arrives as `calendar_state` and
   *  `calendar_code`, for the signed-in app to finish with (or as `calendar=<outcome>`). */
  returnTo: z.url()
})
export type CalendarConnect = z.infer<typeof calendarConnectSchema>

export const calendarConnectStartSchema = z.object({
  /** Google's consent page, to open in a browser. */
  url: z.url()
})
export type CalendarConnectStart = z.infer<typeof calendarConnectStartSchema>

/** Finishing a connection: what Google's answer brought back to the app. Only the account that
 *  started connecting can finish it, so nobody can attach their calendar to someone else's account
 *  (or someone else's calendar to theirs) by sharing a consent link. */
export const calendarFinishSchema = z.object({
  state: z.string().min(1).max(200),
  code: z.string().min(1).max(2000)
})
export type CalendarFinish = z.infer<typeof calendarFinishSchema>

export const calendarConnectOutcomeSchema = z.enum([
  'connected',
  'cancelled',
  'missing_permission',
  'expired',
  'failed'
])
export type CalendarConnectOutcome = z.infer<typeof calendarConnectOutcomeSchema>

export const calendarFinishResultSchema = z.object({
  outcome: calendarConnectOutcomeSchema,
  connection: calendarConnectionSchema
})
export type CalendarFinishResult = z.infer<typeof calendarFinishResultSchema>

export type CalendarConnectionResult =
  { ok: true; connection: CalendarConnection } | { ok: false; reason: AccountFailure }

/** Connecting from an app: how it went (`redirected`: the web app has gone to Google's page). */
export type CalendarConnectResult =
  { ok: true; outcome: CalendarConnectOutcome | 'redirected' } | { ok: false; reason: AccountFailure }

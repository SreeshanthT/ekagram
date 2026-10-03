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
  /** Where the browser goes once Google has answered: a page of one of the apps (a trusted origin).
   *  Without it, the server shows a "you can close this tab" page (the desktop's flow). */
  returnTo: z.url().optional()
})
export type CalendarConnect = z.infer<typeof calendarConnectSchema>

export const calendarConnectStartSchema = z.object({
  /** Google's consent page, to open in a browser. */
  url: z.url()
})
export type CalendarConnectStart = z.infer<typeof calendarConnectStartSchema>

export type CalendarConnectionResult =
  { ok: true; connection: CalendarConnection } | { ok: false; reason: AccountFailure }

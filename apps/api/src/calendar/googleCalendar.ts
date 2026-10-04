import type { GoogleClient } from './googleAuth'

// The parts of the Google Calendar API (v3) that sync uses (#146), over fetch, with typed failures:
// the sync decides per failure whether to skip one event or stop and try again later.

/** A Google event as the API returns it (the fields sync reads). */
export interface GoogleEvent {
  id: string
  etag?: string
  status?: 'confirmed' | 'tentative' | 'cancelled'
  summary?: string
  description?: string
  start?: GoogleTime
  end?: GoogleTime
  recurrence?: string[]
  recurringEventId?: string
  originalStartTime?: GoogleTime
  reminders?: { useDefault?: boolean; overrides?: { method?: string; minutes?: number }[] }
  created?: string
  updated?: string
  /** Ekagram's own marks on events it put in Google: which record each is. */
  extendedProperties?: { private?: { ekagramId?: string; ekagramTaskId?: string } }
}

export interface GoogleTime {
  date?: string
  dateTime?: string
  timeZone?: string
}

export interface EventsPage {
  items: GoogleEvent[]
  nextPageToken?: string
  nextSyncToken?: string
  timeZone?: string
  defaultReminders?: { method?: string; minutes?: number }[]
}

/** Google said no. `status` 404/410: gone; 409: the id is taken; 401/403: access; 429/5xx: try later. */
export class GoogleApiError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string
  ) {
    super(`Google Calendar answered ${status} (${reason})`)
    this.name = 'GoogleApiError'
  }
  /** Worth trying again later (rather than giving up on this one request). */
  get transient(): boolean {
    return this.status === 429 || this.status >= 500 || (this.status === 403 && /rateLimit/i.test(this.reason))
  }
}

/** A sync token Google no longer accepts: list everything again. */
export class SyncTokenExpired extends Error {
  constructor() {
    super('Google’s sync token expired')
    this.name = 'SyncTokenExpired'
  }
}

const enc = encodeURIComponent

export function googleCalendarApi(client: GoogleClient, accessToken: () => Promise<string>) {
  const doFetch = client.fetch ?? fetch

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await doFetch(`${client.endpoints.calendar}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await accessToken()}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000)
    })
    if (res.status === 204) return undefined as T
    const json = (await res.json().catch(() => ({}))) as {
      error?: { message?: string; errors?: { reason?: string }[] }
    }
    if (!res.ok) {
      const reason = json.error?.errors?.[0]?.reason ?? json.error?.message ?? 'unknown'
      throw new GoogleApiError(res.status, reason)
    }
    return json as T
  }

  return {
    /** A page of a calendar's events: everything (with deleted ones), or what changed since a sync token. */
    async listEvents(calendarId: string, { syncToken, pageToken }: { syncToken?: string | null; pageToken?: string }) {
      const params = new URLSearchParams({ showDeleted: 'true', singleEvents: 'false', maxResults: '250' })
      if (syncToken) params.set('syncToken', syncToken)
      if (pageToken) params.set('pageToken', pageToken)
      try {
        return await request<EventsPage>('GET', `/calendars/${enc(calendarId)}/events?${params}`)
      } catch (err) {
        if (err instanceof GoogleApiError && err.status === 410) throw new SyncTokenExpired()
        throw err
      }
    },
    insertEvent: (calendarId: string, event: object) =>
      request<GoogleEvent>('POST', `/calendars/${enc(calendarId)}/events`, event),
    /** Replaces an event (or one occurrence of a repeating one, by its instance id). */
    updateEvent: (calendarId: string, eventId: string, event: object) =>
      request<GoogleEvent>('PUT', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, event),
    async deleteEvent(calendarId: string, eventId: string): Promise<void> {
      try {
        await request<void>('DELETE', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`)
      } catch (err) {
        // Already gone is what was wanted.
        if (!(err instanceof GoogleApiError && (err.status === 404 || err.status === 410))) throw err
      }
    },
    createCalendar: (summary: string, timeZone: string) =>
      request<{ id: string }>('POST', '/calendars', { summary, timeZone }),
    async deleteCalendar(calendarId: string): Promise<void> {
      try {
        await request<void>('DELETE', `/calendars/${enc(calendarId)}`)
      } catch (err) {
        if (!(err instanceof GoogleApiError && (err.status === 404 || err.status === 410))) throw err
      }
    },
    /** Asks Google to notify `address` when the calendar changes. */
    watch: (calendarId: string, channel: { id: string; token: string; address: string }) =>
      request<{ resourceId: string; expiration?: string }>('POST', `/calendars/${enc(calendarId)}/events/watch`, {
        ...channel,
        type: 'web_hook'
      }),
    stopChannel: (id: string, resourceId: string) => request<void>('POST', '/channels/stop', { id, resourceId })
  }
}

export type GoogleCalendarApi = ReturnType<typeof googleCalendarApi>

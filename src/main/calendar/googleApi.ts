const API_BASE = 'https://www.googleapis.com/calendar/v3'
const CALENDAR_SUMMARY = 'Ekagram Tasks'

export interface RemoteCalendarEvent {
  id: string
  title: string
  notes: string
  /** ISO date (YYYY-MM-DD) - all-day events only, since tasks don't track time-of-day. */
  dueDate: string
  /** ISO datetime, Google's own last-modified timestamp for this event. */
  updated: string
  deleted: boolean
}

export interface TaskLikeForCalendar {
  title: string
  notes?: string
  dueDate: string
}

interface GoogleEventRaw {
  id: string
  status?: string
  summary?: string
  description?: string
  start?: { date?: string }
  updated: string
}

function addOneDay(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10)
}

function toRemoteEvent(raw: GoogleEventRaw): RemoteCalendarEvent {
  return {
    id: raw.id,
    title: raw.summary ?? '',
    notes: raw.description ?? '',
    dueDate: raw.start?.date ?? '',
    updated: raw.updated,
    deleted: raw.status === 'cancelled'
  }
}

// Google represents an all-day event's end as *exclusive* - a single-day event's end.date is
// the following day, not the same day as start.date.
function toGoogleEventBody(task: TaskLikeForCalendar): Record<string, unknown> {
  return {
    summary: task.title,
    description: task.notes || undefined,
    start: { date: task.dueDate },
    end: { date: addOneDay(task.dueDate) }
  }
}

async function googleFetch(accessToken: string, path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }
  })
}

/** Finds the app's dedicated calendar by name if it already exists, or creates it. Never touches
 *  any other calendar the user already has. */
export async function findOrCreateDedicatedCalendar(accessToken: string): Promise<{ id: string; name: string }> {
  const listRes = await googleFetch(accessToken, '/users/me/calendarList?minAccessRole=owner')
  if (!listRes.ok) throw new Error(`Failed to list calendars (${listRes.status}): ${await listRes.text()}`)
  const list = (await listRes.json()) as { items?: { id: string; summary: string }[] }
  const existing = list.items?.find((c) => c.summary === CALENDAR_SUMMARY)
  if (existing) return { id: existing.id, name: existing.summary }

  const createRes = await googleFetch(accessToken, '/calendars', {
    method: 'POST',
    body: JSON.stringify({ summary: CALENDAR_SUMMARY })
  })
  if (!createRes.ok) {
    throw new Error(
      `Failed to create the "${CALENDAR_SUMMARY}" calendar (${createRes.status}): ${await createRes.text()}`
    )
  }
  const created = (await createRes.json()) as { id: string; summary: string }
  return { id: created.id, name: created.summary }
}

export interface ListEventsResult {
  events: RemoteCalendarEvent[]
  nextSyncToken: string | null
  /** true if Google's syncToken had expired/been invalidated (410) - the events returned are a
   *  fresh full list rather than a delta, so the caller should treat every current task as unmatched. */
  fullResync: boolean
}

/** Lists everything changed since syncToken (or everything, on the first call / after a 410). */
export async function listEvents(
  accessToken: string,
  calendarId: string,
  syncToken: string | null
): Promise<ListEventsResult> {
  const events: RemoteCalendarEvent[] = []
  let pageToken: string | undefined
  let nextSyncToken: string | null = null
  let fullResync = false
  let effectiveSyncToken = syncToken

  for (;;) {
    const params = new URLSearchParams({ showDeleted: 'true', singleEvents: 'true' })
    if (pageToken) params.set('pageToken', pageToken)
    if (effectiveSyncToken) params.set('syncToken', effectiveSyncToken)

    const res = await googleFetch(accessToken, `/calendars/${encodeURIComponent(calendarId)}/events?${params}`)

    if (res.status === 410) {
      // syncToken expired or was invalidated server-side - restart as a full listing.
      fullResync = true
      effectiveSyncToken = null
      pageToken = undefined
      events.length = 0
      continue
    }
    if (!res.ok) throw new Error(`Failed to list calendar events (${res.status}): ${await res.text()}`)

    const json = (await res.json()) as { items?: GoogleEventRaw[]; nextPageToken?: string; nextSyncToken?: string }
    for (const item of json.items ?? []) events.push(toRemoteEvent(item))
    pageToken = json.nextPageToken
    if (json.nextSyncToken) nextSyncToken = json.nextSyncToken
    if (!pageToken) break
  }

  return { events, nextSyncToken, fullResync }
}

export async function insertEvent(
  accessToken: string,
  calendarId: string,
  task: TaskLikeForCalendar
): Promise<RemoteCalendarEvent> {
  const res = await googleFetch(accessToken, `/calendars/${encodeURIComponent(calendarId)}/events`, {
    method: 'POST',
    body: JSON.stringify(toGoogleEventBody(task))
  })
  if (!res.ok) throw new Error(`Failed to create calendar event (${res.status}): ${await res.text()}`)
  return toRemoteEvent((await res.json()) as GoogleEventRaw)
}

export async function updateEvent(
  accessToken: string,
  calendarId: string,
  eventId: string,
  task: TaskLikeForCalendar
): Promise<RemoteCalendarEvent> {
  const res = await googleFetch(
    accessToken,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
    { method: 'PATCH', body: JSON.stringify(toGoogleEventBody(task)) }
  )
  if (!res.ok) throw new Error(`Failed to update calendar event (${res.status}): ${await res.text()}`)
  return toRemoteEvent((await res.json()) as GoogleEventRaw)
}

export async function deleteEvent(accessToken: string, calendarId: string, eventId: string): Promise<void> {
  const res = await googleFetch(
    accessToken,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
    { method: 'DELETE' }
  )
  // 404/410 both mean "already gone" - that's the outcome we wanted either way.
  if (!res.ok && res.status !== 404 && res.status !== 410) {
    throw new Error(`Failed to delete calendar event (${res.status}): ${await res.text()}`)
  }
}

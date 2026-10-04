import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

// A stand-in for Google (#146): OAuth and the Calendar API, in memory, for tests and local runs
// (GOOGLE_ENDPOINTS_URL). Its consent page approves at once, so a browser driven through the real flow
// comes straight back. Calendars behave like Google's in the ways sync depends on: etags and `updated`
// change with every write, deleted events stay listed as cancelled, sync tokens return what changed
// (and can be made to expire), a repeating event's occurrences are changed or cancelled as exceptions
// by instance id, an id can't be used twice, and calls need a live access token.

export interface FakeConsent {
  /** The scopes granted (default: everything asked for). */
  scope?: string
  email?: string
  /** Leave out the refresh token, as Google does on a repeat consent without prompt=consent. */
  noRefreshToken?: boolean
}

export interface FakeEvent {
  id: string
  etag: string
  status: 'confirmed' | 'cancelled'
  updated: string
  created: string
  summary?: string
  description?: string
  start?: { date?: string; dateTime?: string; timeZone?: string }
  end?: { date?: string; dateTime?: string; timeZone?: string }
  recurrence?: string[]
  recurringEventId?: string
  originalStartTime?: { date?: string; dateTime?: string; timeZone?: string }
  reminders?: unknown
  [key: string]: unknown
}

interface FakeCalendar {
  id: string
  summary: string
  timeZone: string
  events: Map<string, FakeEvent & { seq: number }>
}

export interface FakeGoogle {
  url: string
  /** What the next consent grants. */
  nextConsent: FakeConsent
  /** Refresh tokens issued and not revoked. */
  liveRefreshTokens(): string[]
  /** Every token revoked (refresh or access). */
  revoked: string[]
  /** The person's calendars (the primary one's id is their address). */
  calendars(email: string): { id: string; summary: string }[]
  /** A calendar's events, as Google holds them (cancelled ones too). */
  events(email: string, calendarId?: string): FakeEvent[]
  /** The person adds an event in Google Calendar. */
  add(email: string, event: Partial<FakeEvent>, calendarId?: string): FakeEvent
  /** The person changes an event in Google Calendar (an occurrence, by its instance id). */
  edit(email: string, id: string, changes: Partial<FakeEvent>, calendarId?: string): FakeEvent
  /** The person deletes an event (or one occurrence) in Google Calendar. */
  remove(email: string, id: string, calendarId?: string): void
  /** Makes every sync token so far expire (Google answers 410). */
  expireSyncTokens(): void
  /** Push-notification channels open now. */
  channels: Map<string, { resourceId: string; token: string; address: string; email: string }>
  /** The next Calendar API call fails with this status. */
  failNext: number | null
  /** Refuses calls this picks (by "METHOD /path" and body) with the status it returns. */
  refuse: ((call: string, body: Record<string, unknown>) => number | null) | null
  /** Calls made to the Calendar API, as "METHOD /path". */
  calls: string[]
  close(): Promise<void>
}

const random = () => randomBytes(16).toString('hex')
/** Google's event ids: base32hex. */
const newEventId = () => [...randomBytes(13)].map((b) => '0123456789abcdefghijklmnopqrstuv'[b % 32]).join('')

async function readBody(req: IncomingMessage): Promise<string> {
  let body = ''
  for await (const chunk of req) body += chunk
  return body
}

function json(res: ServerResponse, status: number, body?: unknown): void {
  if (body === undefined) {
    res.writeHead(status)
    res.end()
    return
  }
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

const apiError = (res: ServerResponse, status: number, reason: string) =>
  json(res, status, { error: { code: status, message: reason, errors: [{ reason }] } })

const idToken = (email: string) =>
  ['e30', Buffer.from(JSON.stringify({ email })).toString('base64url'), 'sig'].join('.')

export async function startFakeGoogle(port = 0): Promise<FakeGoogle> {
  const codes = new Map<string, { challenge: string; redirectUri: string; consent: FakeConsent; scope: string }>()
  const refreshTokens = new Map<string, { scope: string; email: string }>()
  const accessTokens = new Map<string, string>()
  const newAccessToken = (email: string) => {
    const token = `access-${random()}`
    accessTokens.set(token, email)
    return token
  }
  const revoked: string[] = []
  const calendarsByEmail = new Map<string, Map<string, FakeCalendar>>()
  let seq = 0
  let tokensValidFrom = 0

  const calendarsOf = (email: string) => {
    let calendars = calendarsByEmail.get(email)
    if (!calendars) {
      calendars = new Map([[email, { id: email, summary: email, timeZone: 'Europe/London', events: new Map() }]])
      calendarsByEmail.set(email, calendars)
    }
    return calendars
  }
  const calendarOf = (email: string, id: string) => calendarsOf(email).get(id === 'primary' ? email : id)

  /** Stores a write: a new etag, `updated` and change number, as Google does. */
  function write(calendar: FakeCalendar, event: Partial<FakeEvent> & { id: string }): FakeEvent {
    const now = new Date().toISOString()
    const previous = calendar.events.get(event.id)
    const stored = {
      ...event,
      status: event.status ?? 'confirmed',
      created: previous?.created ?? now,
      updated: now,
      etag: `"${random()}"`,
      seq: ++seq
    } as FakeEvent & { seq: number }
    calendar.events.set(event.id, stored)
    return view(stored)
  }
  /** An event as the API shows it (without the fake's change number). */
  const view = (stored: FakeEvent & { seq: number }): FakeEvent => {
    const event: FakeEvent & { seq?: number } = { ...stored }
    delete event.seq
    return event
  }

  /** The series an instance id belongs to, if that's what it is: "<series>_<start>". */
  function instanceOf(calendar: FakeCalendar, id: string) {
    const match = /^(.+)_(\d{8}(T\d{6}Z)?)$/.exec(id)
    const series = match && calendar.events.get(match[1])
    if (!match || !series?.recurrence) return null
    const basic = match[2]
    const originalStartTime = match[3]
      ? {
          dateTime: `${basic.slice(0, 4)}-${basic.slice(4, 6)}-${basic.slice(6, 8)}T${basic.slice(9, 11)}:${basic.slice(11, 13)}:${basic.slice(13, 15)}Z`,
          timeZone: series.start?.timeZone
        }
      : { date: `${basic.slice(0, 4)}-${basic.slice(4, 6)}-${basic.slice(6, 8)}` }
    return { series, originalStartTime }
  }

  const fake: Omit<FakeGoogle, 'url' | 'close'> = {
    nextConsent: {},
    liveRefreshTokens: () => [...refreshTokens.keys()],
    revoked,
    calendars: (email) => [...calendarsOf(email).values()].map(({ id, summary }) => ({ id, summary })),
    events: (email, calendarId = 'primary') => [...(calendarOf(email, calendarId)?.events.values() ?? [])].map(view),
    add: (email, event, calendarId = 'primary') =>
      write(calendarOf(email, calendarId)!, { ...event, id: event.id ?? newEventId() }),
    edit(email, id, changes, calendarId = 'primary') {
      const calendar = calendarOf(email, calendarId)!
      const existing = calendar.events.get(id)
      const instance = existing ? null : instanceOf(calendar, id)
      const base = existing
        ? view(existing)
        : { id, recurringEventId: instance!.series.id, originalStartTime: instance!.originalStartTime }
      return write(calendar, { ...base, ...changes, id })
    },
    remove(email, id, calendarId = 'primary') {
      const calendar = calendarOf(email, calendarId)!
      const existing = calendar.events.get(id)
      const instance = existing ? null : instanceOf(calendar, id)
      write(calendar, {
        ...(existing
          ? view(existing)
          : { id, recurringEventId: instance?.series.id, originalStartTime: instance?.originalStartTime }),
        status: 'cancelled'
      })
    },
    expireSyncTokens: () => {
      tokensValidFrom = seq + 1
    },
    channels: new Map(),
    failNext: null,
    refuse: null,
    calls: []
  }

  async function calendarApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const email = accessTokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''))
    if (!email) return apiError(res, 401, 'authError')
    const path = url.pathname.slice('/calendar/v3'.length)
    fake.calls.push(`${req.method} ${path}`)
    if (fake.failNext) {
      const status = fake.failNext
      fake.failNext = null
      return apiError(res, status, status === 503 ? 'backendError' : 'failed')
    }
    const body = req.method === 'POST' || req.method === 'PUT' ? JSON.parse((await readBody(req)) || '{}') : {}
    const refusal = fake.refuse?.(`${req.method} ${path}`, body)
    if (refusal) return apiError(res, refusal, 'refused')

    if (req.method === 'POST' && path === '/calendars') {
      const calendar: FakeCalendar = {
        id: `${newEventId()}@group.calendar.google.com`,
        summary: body.summary,
        timeZone: body.timeZone,
        events: new Map()
      }
      calendarsOf(email).set(calendar.id, calendar)
      return json(res, 200, { id: calendar.id, summary: calendar.summary })
    }
    if (req.method === 'POST' && path === '/channels/stop') {
      fake.channels.delete(body.id)
      return json(res, 204)
    }
    const calendarMatch = /^\/calendars\/([^/]+)(\/events(\/watch|\/([^/]+))?)?$/.exec(path)
    if (!calendarMatch) return apiError(res, 404, 'notFound')
    const calendarId = decodeURIComponent(calendarMatch[1])
    const calendar = calendarOf(email, calendarId)
    if (!calendar) return apiError(res, 404, 'notFound')

    if (!calendarMatch[2]) {
      if (req.method === 'DELETE' && calendar.id !== email) {
        calendarsOf(email).delete(calendar.id)
        return json(res, 204)
      }
      return apiError(res, 400, 'badRequest')
    }

    if (calendarMatch[3] === '/watch' && req.method === 'POST') {
      const resourceId = random()
      fake.channels.set(body.id, { resourceId, token: body.token, address: body.address, email })
      return json(res, 200, { id: body.id, resourceId, expiration: String(Date.now() + 7 * 86_400_000) })
    }

    const eventId = calendarMatch[4] ? decodeURIComponent(calendarMatch[4]) : null
    if (!eventId && req.method === 'GET') {
      const syncToken = url.searchParams.get('syncToken')
      const since = syncToken ? Number(syncToken.split(':')[1]) : 0
      if (syncToken && (!syncToken.startsWith(`${calendar.id}:`) || since < tokensValidFrom - 1)) {
        return apiError(res, 410, 'fullSyncRequired')
      }
      const all = [...calendar.events.values()].filter((e) => e.seq > since).sort((a, b) => a.seq - b.seq)
      const offset = Number(url.searchParams.get('pageToken') ?? 0)
      const size = Number(url.searchParams.get('maxResults') ?? 250)
      const page = all.slice(offset, offset + size)
      const more = offset + size < all.length
      return json(res, 200, {
        items: page.map(view),
        timeZone: calendar.timeZone,
        defaultReminders: [{ method: 'popup', minutes: 30 }],
        ...(more ? { nextPageToken: String(offset + size) } : { nextSyncToken: `${calendar.id}:${seq}` })
      })
    }
    if (!eventId && req.method === 'POST') {
      const id = body.id ?? newEventId()
      if (!/^[0-9a-v]{5,1024}$/.test(id)) return apiError(res, 400, 'invalid')
      if (calendar.events.has(id)) return apiError(res, 409, 'duplicate')
      return json(res, 200, write(calendar, { ...body, id }))
    }
    if (eventId && req.method === 'PUT') {
      const existing = calendar.events.get(eventId)
      const instance = existing ? null : instanceOf(calendar, eventId)
      if (!existing && !instance) return apiError(res, 404, 'notFound')
      const keep = existing?.recurringEventId
        ? { recurringEventId: existing.recurringEventId, originalStartTime: existing.originalStartTime }
        : instance
          ? { recurringEventId: instance.series.id, originalStartTime: instance.originalStartTime }
          : {}
      return json(res, 200, write(calendar, { ...body, ...keep, id: eventId, status: body.status ?? 'confirmed' }))
    }
    if (eventId && req.method === 'DELETE') {
      const existing = calendar.events.get(eventId)
      if (!existing || existing.status === 'cancelled') return apiError(res, existing ? 410 : 404, 'deleted')
      write(calendar, { ...view(existing), status: 'cancelled' })
      return json(res, 204)
    }
    return apiError(res, 400, 'badRequest')
  }

  const server = createServer(async (req, res): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://fake')
    if (url.pathname.startsWith('/calendar/v3/')) return calendarApi(req, res, url)
    const form = req.method === 'POST' ? new URLSearchParams(await readBody(req)) : new URLSearchParams()

    // The consent page: approves straight away.
    if (req.method === 'GET' && url.pathname === '/o/oauth2/v2/auth') {
      const code = random()
      const consent = fake.nextConsent
      fake.nextConsent = {}
      codes.set(code, {
        challenge: url.searchParams.get('code_challenge') ?? '',
        redirectUri: url.searchParams.get('redirect_uri') ?? '',
        consent,
        scope: consent.scope ?? url.searchParams.get('scope') ?? ''
      })
      const back = new URL(url.searchParams.get('redirect_uri') ?? '')
      back.searchParams.set('code', code)
      back.searchParams.set('state', url.searchParams.get('state') ?? '')
      res.writeHead(302, { location: back.toString() })
      res.end()
      return
    }

    if (req.method === 'POST' && url.pathname === '/token') {
      if (form.get('grant_type') === 'authorization_code') {
        const grant = codes.get(form.get('code') ?? '')
        codes.delete(form.get('code') ?? '')
        const verifier = form.get('code_verifier') ?? ''
        const challenge = createHash('sha256').update(verifier).digest('base64url')
        if (!grant || grant.challenge !== challenge || grant.redirectUri !== form.get('redirect_uri')) {
          return json(res, 400, { error: 'invalid_grant' })
        }
        const email = grant.consent.email ?? 'person@gmail.test'
        const refreshToken = grant.consent.noRefreshToken ? undefined : `refresh-${random()}`
        if (refreshToken) refreshTokens.set(refreshToken, { scope: grant.scope, email })
        return json(res, 200, {
          access_token: newAccessToken(email),
          expires_in: 3599,
          refresh_token: refreshToken,
          scope: grant.scope,
          id_token: idToken(email),
          token_type: 'Bearer'
        })
      }
      if (form.get('grant_type') === 'refresh_token') {
        const grant = refreshTokens.get(form.get('refresh_token') ?? '')
        if (!grant) return json(res, 400, { error: 'invalid_grant' })
        return json(res, 200, { access_token: newAccessToken(grant.email), expires_in: 3599, scope: grant.scope })
      }
      return json(res, 400, { error: 'unsupported_grant_type' })
    }

    if (req.method === 'POST' && url.pathname === '/revoke') {
      // As Google does: revoking any token ends the whole grant (every token of that Google account).
      const token = form.get('token') ?? ''
      revoked.push(token)
      const email = refreshTokens.get(token)?.email ?? accessTokens.get(token)
      for (const [t, grant] of refreshTokens) if (grant.email === email) refreshTokens.delete(t)
      for (const [t, owner] of accessTokens) if (owner === email) accessTokens.delete(t)
      return json(res, 200, {})
    }

    json(res, 404, { error: { code: 404, message: 'Not Found' } })
  })
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  return Object.assign(fake, {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  })
}

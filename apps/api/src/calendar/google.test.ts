import { describe, expect, it, vi } from 'vitest'
import {
  GoogleGrantError,
  consentUrl,
  exchangeCode,
  hasCalendarScopes,
  refreshAccessToken,
  revokeToken,
  type GoogleClient
} from './googleAuth'
import { GoogleApiError, SyncTokenExpired, googleCalendarApi } from './googleCalendar'

const endpoints = {
  auth: 'https://auth.test/o',
  token: 'https://auth.test/token',
  revoke: 'https://auth.test/revoke',
  calendar: 'https://cal.test/v3'
}

/** A client whose requests get `respond`'s answers. */
function client(
  respond: (url: string, init: RequestInit) => Response
): GoogleClient & { fetch: ReturnType<typeof vi.fn> } {
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => respond(String(url), init ?? {}))
  return {
    clientId: 'id',
    clientSecret: 'secret',
    endpoints,
    redirectUri: 'https://api.test/cb',
    fetch: fetchImpl as never
  }
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('Google OAuth', () => {
  it('asks for consent with PKCE, naming the account when it knows it', () => {
    const c = client(() => json(200, {}))
    expect(new URL(consentUrl(c, 's', 'ch', 'me@x.test')).searchParams.get('login_hint')).toBe('me@x.test')
    expect(new URL(consentUrl(c, 's', 'ch')).searchParams.has('login_hint')).toBe(false)
  })

  it('reads what the token endpoint returns, with sensible defaults', async () => {
    const idToken = ['e30', Buffer.from(JSON.stringify({ email: 'me@x.test' })).toString('base64url'), 's'].join('.')
    const full = await exchangeCode(
      client(() =>
        json(200, { access_token: 'a', refresh_token: 'r', expires_in: 60, scope: 'x y', id_token: idToken })
      ),
      'code',
      'verifier'
    )
    expect(full).toMatchObject({ accessToken: 'a', refreshToken: 'r', scope: 'x y', email: 'me@x.test' })
    const bare = await refreshAccessToken(
      client(() => json(200, { access_token: 'a' })),
      'r'
    )
    expect(bare).toMatchObject({ refreshToken: null, scope: '', email: null })
    expect(bare.expiresAt.getTime()).toBeGreaterThan(Date.now() + 3000_000)
    for (const id_token of ['not-a-jwt', ['e30', Buffer.from('{"email":5}').toString('base64url'), 's'].join('.')]) {
      expect(
        (
          await refreshAccessToken(
            client(() => json(200, { access_token: 'a', id_token })),
            'r'
          )
        ).email
      ).toBeNull()
    }
  })

  it('tells a refused grant from other failures', async () => {
    await expect(
      refreshAccessToken(
        client(() => json(400, { error: 'invalid_grant' })),
        'r'
      )
    ).rejects.toBeInstanceOf(GoogleGrantError)
    await expect(
      refreshAccessToken(
        client(() => json(500, { error: 'server_error' })),
        'r'
      )
    ).rejects.toThrow(/500 \(server_error\)/)
    await expect(
      refreshAccessToken(
        client(() => new Response('oops', { status: 502 })),
        'r'
      )
    ).rejects.toThrow(/no error code/)
    await expect(
      refreshAccessToken(
        client(() => json(200, {})),
        'r'
      )
    ).rejects.toThrow(/no access token/)
  })

  it('revokes, and checks the calendar permissions were granted', async () => {
    const c = client(() => json(200, {}))
    await revokeToken(c, 'tok')
    expect(c.fetch).toHaveBeenCalledWith(endpoints.revoke, expect.objectContaining({ method: 'POST' }))
    expect(
      hasCalendarScopes(
        'openid https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.app.created'
      )
    ).toBe(true)
    expect(hasCalendarScopes('openid https://www.googleapis.com/auth/calendar.events')).toBe(false)
  })
})

describe('Google Calendar API', () => {
  const api = (respond: (url: string, init: RequestInit) => Response) =>
    googleCalendarApi(client(respond), async () => 'token')

  it('says which failures are worth trying again', () => {
    expect(new GoogleApiError(429, 'rateLimitExceeded').transient).toBe(true)
    expect(new GoogleApiError(503, 'backendError').transient).toBe(true)
    expect(new GoogleApiError(403, 'userRateLimitExceeded').transient).toBe(true)
    expect(new GoogleApiError(403, 'forbidden').transient).toBe(false)
    expect(new GoogleApiError(400, 'invalid').transient).toBe(false)
  })

  it('reads Google’s error, however it’s given', async () => {
    const failing = (body: unknown) => api(() => json(400, body)).insertEvent('primary', {})
    await expect(failing({ error: { errors: [{ reason: 'invalid' }] } })).rejects.toMatchObject({ reason: 'invalid' })
    await expect(failing({ error: { message: 'Bad thing' } })).rejects.toMatchObject({ reason: 'Bad thing' })
    await expect(failing({})).rejects.toMatchObject({ reason: 'unknown' })
  })

  it('turns an expired sync token into a full listing, and passes other failures on', async () => {
    await expect(api(() => json(410, {})).listEvents('primary', { syncToken: 'old' })).rejects.toBeInstanceOf(
      SyncTokenExpired
    )
    await expect(api(() => json(500, {})).listEvents('primary', {})).rejects.toBeInstanceOf(GoogleApiError)
  })

  it('takes "already gone" as done when deleting, but not other failures', async () => {
    const gone = api(() => json(404, {}))
    await expect(gone.deleteEvent('primary', 'e')).resolves.toBeUndefined()
    await expect(gone.deleteCalendar('c')).resolves.toBeUndefined()
    const broken = api(() => json(500, {}))
    await expect(broken.deleteEvent('primary', 'e')).rejects.toBeInstanceOf(GoogleApiError)
    await expect(broken.deleteCalendar('c')).rejects.toBeInstanceOf(GoogleApiError)
    await expect(api(() => new Response(null, { status: 204 })).deleteEvent('primary', 'e')).resolves.toBeUndefined()
  })
})

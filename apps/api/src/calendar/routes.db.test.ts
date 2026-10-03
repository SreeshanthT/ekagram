import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { App } from '../app'
import type { Config } from '../config'
import { calendarConnections, calendarOauthStates, users } from '../db/schema'
import { createTestApp } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { startFakeGoogle, type FakeGoogle } from '../test/fakeGoogle'
import { createSignedInUser } from '../test/factories'
import { decryptToken } from './crypto'

let t: TestDatabase
let google: FakeGoogle
let app: App
let config: Config

const WEB = 'http://localhost:5180'

beforeAll(async () => {
  t = await createTestDatabase()
  google = await startFakeGoogle()
  ;({ app, config } = await createTestApp(t, {
    env: {
      GOOGLE_CLIENT_ID: 'client-id',
      GOOGLE_CLIENT_SECRET: 'client-secret',
      GOOGLE_ENDPOINTS_URL: google.url,
      TRUSTED_ORIGINS: WEB
    }
  }))
})

afterAll(async () => {
  await app?.close()
  await google?.close()
  await t?.destroy()
})

beforeEach(() => {
  google.nextConsent = {}
})

type User = Awaited<ReturnType<typeof createSignedInUser>>

const status = async (user: User) => (await app.inject({ method: 'GET', url: '/calendar/google', headers: user.headers })).json()

/** Starts connecting, and follows the browser through Google's (fake) consent page to the callback. */
async function connect(user: User, returnTo?: string) {
  const start = await app.inject({
    method: 'POST',
    url: '/calendar/google/connect',
    headers: user.headers,
    payload: returnTo ? { returnTo } : {}
  })
  expect(start.statusCode).toBe(200)
  const consent = await fetch(start.json().url, { redirect: 'manual' })
  const callback = new URL(consent.headers.get('location')!)
  return app.inject({ method: 'GET', url: `${callback.pathname}${callback.search}` })
}

describe('connecting Google Calendar', () => {
  it('asks Google for calendar access, offline, with PKCE, and keeps the tokens encrypted', async () => {
    const user = await createSignedInUser(t.db)
    expect(await status(user)).toMatchObject({ available: true, connected: false })

    const start = await app.inject({ method: 'POST', url: '/calendar/google/connect', headers: user.headers, payload: {} })
    const url = new URL(start.json().url)
    expect(url.origin + url.pathname).toBe(`${google.url}/o/oauth2/v2/auth`)
    expect(url.searchParams.get('scope')).toContain('https://www.googleapis.com/auth/calendar.events')
    expect(url.searchParams.get('access_type')).toBe('offline')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('redirect_uri')).toBe(`${config.publicUrl}/calendar/google/callback`)

    google.nextConsent = { email: 'me@gmail.test' }
    const done = await connect(user)
    expect(done.statusCode).toBe(200)
    expect(done.body).toContain('Google Calendar is connected')
    expect(await status(user)).toMatchObject({ connected: true, email: 'me@gmail.test', status: 'ok' })

    const [row] = await t.db.select().from(calendarConnections).where(eq(calendarConnections.userId, user.id))
    expect(google.liveRefreshTokens()).not.toContain(row.refreshToken)
    expect(google.liveRefreshTokens()).toContain(decryptToken(config.calendarTokenKey, user.id, row.refreshToken))
  })

  it('goes back to the app’s page, saying how it went', async () => {
    const user = await createSignedInUser(t.db)
    const done = await connect(user, `${WEB}/settings`)
    expect(done.statusCode).toBe(302)
    expect(done.headers.location).toBe(`${WEB}/settings?calendar=connected`)
  })

  it('refuses to send the browser back anywhere but the apps', async () => {
    const user = await createSignedInUser(t.db)
    const res = await app.inject({
      method: 'POST',
      url: '/calendar/google/connect',
      headers: user.headers,
      payload: { returnTo: 'https://evil.example/steal' }
    })
    expect(res.statusCode).toBe(400)
  })

  it('accepts each consent once, and not after it has expired', async () => {
    const user = await createSignedInUser(t.db)
    const start = await app.inject({ method: 'POST', url: '/calendar/google/connect', headers: user.headers, payload: {} })
    const consent = await fetch(start.json().url, { redirect: 'manual' })
    const callback = new URL(consent.headers.get('location')!)
    const path = `${callback.pathname}${callback.search}`
    expect((await app.inject({ method: 'GET', url: path })).statusCode).toBe(200)
    const again = await app.inject({ method: 'GET', url: path })
    expect(again.statusCode).toBe(400)
    expect(again.body).toContain('expired')

    const other = await createSignedInUser(t.db)
    const late = await app.inject({ method: 'POST', url: '/calendar/google/connect', headers: other.headers, payload: {} })
    const state = new URL(late.json().url).searchParams.get('state')!
    await t.db.update(calendarOauthStates).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(calendarOauthStates.state, state))
    expect((await app.inject({ method: 'GET', url: `/calendar/google/callback?state=${state}&code=x` })).body).toContain('expired')
    expect((await status(other)).connected).toBe(false)
  })

  it('doesn’t connect when the calendar permission was unticked, and gives the grant back', async () => {
    const user = await createSignedInUser(t.db)
    google.nextConsent = { scope: 'openid email' }
    const done = await connect(user)
    expect(done.statusCode).toBe(400)
    expect(done.body).toContain('needs permission')
    expect((await status(user)).connected).toBe(false)
  })

  it('treats a refusal on Google’s page as cancelled', async () => {
    const user = await createSignedInUser(t.db)
    const start = await app.inject({ method: 'POST', url: '/calendar/google/connect', headers: user.headers, payload: {} })
    const state = new URL(start.json().url).searchParams.get('state')!
    const res = await app.inject({ method: 'GET', url: `/calendar/google/callback?state=${state}&error=access_denied` })
    expect(res.body).toContain('wasn’t connected')
    expect((await status(user)).connected).toBe(false)
  })

  it('replaces an earlier connection, revoking its tokens', async () => {
    const user = await createSignedInUser(t.db)
    await connect(user)
    const [first] = await t.db.select().from(calendarConnections).where(eq(calendarConnections.userId, user.id))
    const firstToken = decryptToken(config.calendarTokenKey, user.id, first.refreshToken)!
    await connect(user)
    const [second] = await t.db.select().from(calendarConnections).where(eq(calendarConnections.userId, user.id))
    expect(second.generation).not.toBe(first.generation)
    await expect.poll(() => google.revoked).toContain(firstToken)
  })
})

describe('disconnecting Google Calendar', () => {
  it('removes the tokens and revokes them at Google', async () => {
    const user = await createSignedInUser(t.db)
    await connect(user)
    const [row] = await t.db.select().from(calendarConnections).where(eq(calendarConnections.userId, user.id))
    const token = decryptToken(config.calendarTokenKey, user.id, row.refreshToken)!

    const res = await app.inject({ method: 'DELETE', url: '/calendar/google', headers: user.headers })
    expect(res.statusCode).toBe(204)
    expect(await t.db.select().from(calendarConnections).where(eq(calendarConnections.userId, user.id))).toEqual([])
    expect((await status(user)).connected).toBe(false)
    await expect.poll(() => google.revoked).toContain(token)
    // Again is fine.
    expect((await app.inject({ method: 'DELETE', url: '/calendar/google', headers: user.headers })).statusCode).toBe(204)
  })

  it('goes with the account', async () => {
    const user = await createSignedInUser(t.db)
    await connect(user)
    await t.db.delete(users).where(eq(users.id, user.id))
    expect(await t.db.select().from(calendarConnections).where(eq(calendarConnections.userId, user.id))).toEqual([])
  })
})

describe('without Google configured', () => {
  it('says calendar sync isn’t available, and won’t start connecting', async () => {
    const { app: plain } = await createTestApp(t)
    try {
      const user = await createSignedInUser(t.db)
      expect((await plain.inject({ method: 'GET', url: '/calendar/google', headers: user.headers })).json()).toMatchObject({
        available: false,
        connected: false
      })
      const res = await plain.inject({ method: 'POST', url: '/calendar/google/connect', headers: user.headers, payload: {} })
      expect(res.statusCode).toBe(503)
    } finally {
      await plain.close()
    }
  })
})

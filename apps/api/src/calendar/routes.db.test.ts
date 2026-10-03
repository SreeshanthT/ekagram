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
const SETTINGS = `${WEB}/settings`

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

const status = async (user: User) =>
  (await app.inject({ method: 'GET', url: '/calendar/google', headers: user.headers })).json()

const start = (user: User, returnTo = SETTINGS) =>
  app.inject({ method: 'POST', url: '/calendar/google/connect', headers: user.headers, payload: { returnTo } })

/** Through Google's (fake) consent page and the callback: where the browser ends up. */
async function consent(consentUrl: string): Promise<URL> {
  const fromGoogle = await fetch(consentUrl, { redirect: 'manual' })
  const callback = new URL(fromGoogle.headers.get('location')!)
  const res = await app.inject({ method: 'GET', url: `${callback.pathname}${callback.search}` })
  expect(res.statusCode).toBe(302)
  return new URL(res.headers.location as string)
}

const finish = (user: User, back: URL) =>
  app.inject({
    method: 'POST',
    url: '/calendar/google/finish',
    headers: user.headers,
    payload: { state: back.searchParams.get('calendar_state'), code: back.searchParams.get('calendar_code') }
  })

/** Connects all the way, as the app does. */
async function connect(user: User) {
  const back = await consent((await start(user)).json().url)
  return finish(user, back)
}

const storedToken = async (user: User) => {
  const [row] = await t.db.select().from(calendarConnections).where(eq(calendarConnections.userId, user.id))
  return row ? decryptToken(config.calendarTokenKey, user.id, row.refreshToken) : null
}

describe('connecting Google Calendar', () => {
  it('asks Google for calendar access, offline, with PKCE, and keeps the tokens encrypted', async () => {
    const user = await createSignedInUser(t.db)
    expect(await status(user)).toMatchObject({ available: true, connected: false })

    const url = new URL((await start(user)).json().url)
    expect(url.origin + url.pathname).toBe(`${google.url}/o/oauth2/v2/auth`)
    expect(url.searchParams.get('scope')).toContain('https://www.googleapis.com/auth/calendar.events')
    expect(url.searchParams.get('access_type')).toBe('offline')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('redirect_uri')).toBe(`${config.publicUrl}/calendar/google/callback`)

    google.nextConsent = { email: 'me@gmail.test' }
    const back = await consent(url.toString())
    // The callback hands Google's answer to the app's page; nothing is kept until the app finishes.
    expect(back.origin + back.pathname).toBe(SETTINGS)
    expect(back.searchParams.get('calendar_code')).toBeTruthy()
    expect((await status(user)).connected).toBe(false)

    const done = await finish(user, back)
    expect(done.json()).toMatchObject({ outcome: 'connected', connection: { connected: true, email: 'me@gmail.test' } })
    const [row] = await t.db.select().from(calendarConnections).where(eq(calendarConnections.userId, user.id))
    expect(google.liveRefreshTokens()).not.toContain(row.refreshToken)
    expect(google.liveRefreshTokens()).toContain(await storedToken(user))
  })

  it('can only be finished by the account that started it', async () => {
    const attacker = await createSignedInUser(t.db)
    const victim = await createSignedInUser(t.db)
    // The attacker's consent link, followed by the victim with their own Google account.
    google.nextConsent = { email: 'victim@gmail.test' }
    const back = await consent((await start(attacker)).json().url)
    const res = await finish(victim, back)
    expect(res.json().outcome).toBe('expired')
    expect((await status(victim)).connected).toBe(false)
    expect((await status(attacker)).connected).toBe(false)
    // …and the attacker's own attempt is used up only by the attacker (here still live).
    expect((await finish(attacker, back)).json().outcome).toBe('connected')
  })

  it('accepts a desktop loopback listener, but no other page outside the apps', async () => {
    const user = await createSignedInUser(t.db)
    expect((await start(user, 'http://127.0.0.1:53111/calendar')).statusCode).toBe(200)
    expect((await start(user, 'https://evil.example/steal')).statusCode).toBe(400)
    expect((await start(user, 'http://localhost.evil.example/')).statusCode).toBe(400)
  })

  it('finishes each consent once, and not after it has expired (telling the app so)', async () => {
    const user = await createSignedInUser(t.db)
    const back = await consent((await start(user)).json().url)
    expect((await finish(user, back)).json().outcome).toBe('connected')
    expect((await finish(user, back)).json().outcome).toBe('expired')

    const other = await createSignedInUser(t.db)
    const url = new URL((await start(other)).json().url)
    await t.db
      .update(calendarOauthStates)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(calendarOauthStates.state, url.searchParams.get('state')!))
    const late = await consent(url.toString())
    expect(late.searchParams.get('calendar')).toBe('expired')
    expect((await status(other)).connected).toBe(false)
  })

  it('shows a page for an unknown state, and uses nothing up on a HEAD', async () => {
    const res = await app.inject({ method: 'GET', url: '/calendar/google/callback?state=nope&code=x' })
    expect(res.statusCode).toBe(400)
    expect(res.body).toContain('expired')
    expect((await app.inject({ method: 'HEAD', url: '/calendar/google/callback?state=nope' })).statusCode).toBe(404)
  })

  it('doesn’t connect when the calendar permission was unticked', async () => {
    const user = await createSignedInUser(t.db)
    google.nextConsent = { scope: 'openid email' }
    expect((await connect(user)).json().outcome).toBe('missing_permission')
    expect((await status(user)).connected).toBe(false)
  })

  it('treats a refusal on Google’s page as cancelled', async () => {
    const user = await createSignedInUser(t.db)
    const state = new URL((await start(user)).json().url).searchParams.get('state')!
    const res = await app.inject({ method: 'GET', url: `/calendar/google/callback?state=${state}&error=access_denied` })
    expect(new URL(res.headers.location as string).searchParams.get('calendar')).toBe('cancelled')
  })

  it('keeps the grant when the same Google account connects again', async () => {
    const user = await createSignedInUser(t.db)
    google.nextConsent = { email: 'same@gmail.test' }
    await connect(user)
    google.nextConsent = { email: 'same@gmail.test' }
    await connect(user)
    expect(google.liveRefreshTokens()).toContain(await storedToken(user))
  })

  it('revokes the old Google account’s grant when another replaces it', async () => {
    const user = await createSignedInUser(t.db)
    google.nextConsent = { email: 'first@gmail.test' }
    await connect(user)
    const first = (await storedToken(user))!
    google.nextConsent = { email: 'second@gmail.test' }
    await connect(user)
    await expect.poll(() => google.revoked).toContain(first)
    expect(google.liveRefreshTokens()).toContain(await storedToken(user))
    expect(await status(user)).toMatchObject({ email: 'second@gmail.test' })
  })

  it('a declined permission on a second attempt leaves a working connection alone', async () => {
    const user = await createSignedInUser(t.db)
    google.nextConsent = { email: 'me@gmail.test' }
    await connect(user)
    google.nextConsent = { email: 'me@gmail.test', scope: 'openid email' }
    expect((await connect(user)).json().outcome).toBe('missing_permission')
    expect(google.liveRefreshTokens()).toContain(await storedToken(user))
  })
})

describe('disconnecting Google Calendar', () => {
  it('removes the tokens and revokes them at Google', async () => {
    const user = await createSignedInUser(t.db)
    await connect(user)
    const token = (await storedToken(user))!

    const res = await app.inject({ method: 'DELETE', url: '/calendar/google', headers: user.headers })
    expect(res.statusCode).toBe(204)
    expect(await storedToken(user)).toBeNull()
    expect((await status(user)).connected).toBe(false)
    await expect.poll(() => google.liveRefreshTokens()).not.toContain(token)
    // Again is fine.
    expect((await app.inject({ method: 'DELETE', url: '/calendar/google', headers: user.headers })).statusCode).toBe(
      204
    )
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
      expect(
        (await plain.inject({ method: 'GET', url: '/calendar/google', headers: user.headers })).json()
      ).toMatchObject({
        available: false,
        connected: false
      })
      const res = await plain.inject({
        method: 'POST',
        url: '/calendar/google/connect',
        headers: user.headers,
        payload: { returnTo: SETTINGS }
      })
      expect(res.statusCode).toBe(503)
    } finally {
      await plain.close()
    }
  })
})

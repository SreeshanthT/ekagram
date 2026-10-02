import { eq, like } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { App } from '../app'
import { sessions, verifications } from '../db/schema'
import { createTestApp, TEST_PUBLIC_URL } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { createAccount } from '../test/factories'
import { DESKTOP_USER_AGENT } from './desktopSignIn'

let t: TestDatabase
let app: App
let withGoogle: App

beforeAll(async () => {
  t = await createTestDatabase()
  ;({ app } = await createTestApp(t))
  ;({ app: withGoogle } = await createTestApp(t, {
    env: { GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'GOCSPX-test' }
  }))
})

afterAll(async () => {
  await app?.close()
  await withGoogle?.close()
  await t?.destroy()
})

const STATE = 'abcdefghijklmnop0123'
const PASSWORD = 'desktop-sign-in-pw'
let n = 0

/** A browser signed in with a session cookie, as Better Auth leaves it after the Google callback. */
async function signedInBrowser() {
  const email = `browser-${++n}@example.com`
  await createAccount(t.db, email, PASSWORD)
  const res = await app.inject({
    method: 'POST',
    url: '/auth/sign-in/email',
    payload: { email, password: PASSWORD },
    headers: { origin: TEST_PUBLIC_URL },
    remoteAddress: `10.9.0.${n}`
  })
  expect(res.statusCode).toBe(200)
  const cookie = [res.headers['set-cookie']]
    .flat()
    .map((c) => String(c).split(';')[0])
    .join('; ')
  return { email, cookie }
}

const finish = (cookie: string, query = `port=49152&state=${STATE}`) =>
  app.inject({ method: 'GET', url: `/desktop-sign-in/finish?${query}`, headers: { cookie } })

describe('starting', () => {
  it('says whether Google is available', async () => {
    expect((await app.inject({ method: 'GET', url: '/desktop-sign-in/providers' })).json()).toEqual({ google: false })
    expect((await withGoogle.inject({ method: 'GET', url: '/desktop-sign-in/providers' })).json()).toEqual({
      google: true
    })
  })

  it("sends the browser to Google, back to this API, and sets Better Auth's state cookie", async () => {
    const res = await withGoogle.inject({
      method: 'GET',
      url: `/desktop-sign-in/start?provider=google&port=49152&state=${STATE}`
    })
    expect(res.statusCode).toBe(302)
    const google = new URL(res.headers.location as string)
    expect(google.hostname).toBe('accounts.google.com')
    expect(google.searchParams.get('redirect_uri')).toBe(`${TEST_PUBLIC_URL}/auth/callback/google`)
    expect(res.headers['set-cookie']).toBeTruthy()
  })

  it('refuses without Google configured, or with a bad port or state', async () => {
    expect(
      (await app.inject({ method: 'GET', url: `/desktop-sign-in/start?provider=google&port=49152&state=${STATE}` }))
        .statusCode
    ).toBe(404)
    for (const query of [`port=80&state=${STATE}`, `port=49152&state=short`, `port=49152&state=${STATE}%2Fx`]) {
      const res = await withGoogle.inject({ method: 'GET', url: `/desktop-sign-in/start?provider=google&${query}` })
      expect(res.statusCode, query).toBe(400)
    }
  })
})

describe('finishing and exchanging', () => {
  it('gives the app its own session through a one-time code, and signs the browser out', async () => {
    const browser = await signedInBrowser()
    const res = await finish(browser.cookie)
    expect(res.statusCode).toBe(302)
    const callback = new URL(res.headers.location as string)
    expect(callback.origin).toBe('http://127.0.0.1:49152')
    expect(callback.pathname).toBe('/callback')
    expect(callback.searchParams.get('state')).toBe(STATE)
    const code = callback.searchParams.get('code')!
    expect(code.length).toBeGreaterThanOrEqual(40)
    // Only the hash of the code is stored.
    const [stored] = await t.db.select().from(verifications).where(like(verifications.identifier, 'desktop-sign-in:%'))
    expect(stored.identifier).not.toContain(code)

    // The browser's session is over.
    expect((await app.inject({ method: 'GET', url: '/me', headers: { cookie: browser.cookie } })).statusCode).toBe(401)
    expect(String(res.headers['set-cookie'])).toContain('Max-Age=0')

    const exchanged = await app.inject({ method: 'POST', url: '/desktop-sign-in/exchange', payload: { code } })
    expect(exchanged.statusCode).toBe(200)
    const { token, user } = exchanged.json()
    expect(user.email).toBe(browser.email)
    const me = await app.inject({ method: 'GET', url: '/me', headers: { authorization: `Bearer ${token}` } })
    expect(me.json().email).toBe(browser.email)
    const [desktop] = await t.db.select().from(sessions).where(eq(sessions.token, token))
    expect(desktop.userAgent).toBe(DESKTOP_USER_AGENT)

    // Single use.
    const again = await app.inject({ method: 'POST', url: '/desktop-sign-in/exchange', payload: { code } })
    expect(again.statusCode).toBe(400)
  })

  it('refuses an expired code', async () => {
    const browser = await signedInBrowser()
    const code = new URL((await finish(browser.cookie)).headers.location as string).searchParams.get('code')!
    await t.db.update(verifications).set({ expiresAt: new Date(Date.now() - 1000) })
    const res = await app.inject({ method: 'POST', url: '/desktop-sign-in/exchange', payload: { code } })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.message).toMatch(/invalid or has expired/)
  })

  it('tells the waiting app when sign-in was cancelled or had no session', async () => {
    const cancelled = await finish('', `port=49152&state=${STATE}&error=access_denied`)
    expect(new URL(cancelled.headers.location as string).searchParams.get('error')).toBe('cancelled')
    const noSession = await finish('')
    const url = new URL(noSession.headers.location as string)
    expect(url.origin).toBe('http://127.0.0.1:49152')
    expect(url.searchParams.get('error')).toBe('failed')
    expect(url.searchParams.has('code')).toBe(false)
  })

  it('only ever redirects to the loopback address', async () => {
    const res = await finish('', `port=49152&state=${STATE}&host=evil.example`)
    expect(new URL(res.headers.location as string).hostname).toBe('127.0.0.1')
  })
})

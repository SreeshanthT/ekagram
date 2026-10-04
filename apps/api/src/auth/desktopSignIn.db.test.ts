import { createHash, randomBytes } from 'node:crypto'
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

const PASSWORD = 'desktop-sign-in-pw'
let n = 0

const cookiesOf = (setCookie: unknown) =>
  [setCookie]
    .flat()
    .filter(Boolean)
    .map((c) => String(c).split(';')[0])
const sha256 = (v: string) => createHash('sha256').update(v).digest('base64url')

/** What the app does: a state, a verifier and its challenge. */
function appSecrets() {
  const verifier = randomBytes(32).toString('base64url')
  return { state: randomBytes(16).toString('base64url'), verifier, challenge: sha256(verifier) }
}

/** The app opens start in the browser; returns the browser's cookies afterwards. */
async function start(secrets: ReturnType<typeof appSecrets>, port = 49152) {
  const res = await withGoogle.inject({
    method: 'GET',
    url: `/desktop-sign-in/start?${new URLSearchParams({ provider: 'google', port: String(port), state: secrets.state, challenge: secrets.challenge })}`
  })
  expect(res.statusCode).toBe(302)
  return { res, cookies: cookiesOf(res.headers['set-cookie']) }
}

/** The browser after Google: signed in with a session cookie, as Better Auth's callback leaves it. */
async function signInBrowser() {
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
  return { email, cookies: cookiesOf(res.headers['set-cookie']) }
}

const finish = (cookies: string[], query = '') =>
  withGoogle.inject({ method: 'GET', url: `/desktop-sign-in/finish${query}`, headers: { cookie: cookies.join('; ') } })

const exchange = (code: string, verifier: string) =>
  app.inject({ method: 'POST', url: '/desktop-sign-in/exchange', payload: { code, verifier } })

/** Start, Google, finish: the code the app's loopback receives. */
async function fullFlow(secrets = appSecrets()) {
  const started = await start(secrets)
  const browser = await signInBrowser()
  const res = await finish([...started.cookies, ...browser.cookies])
  expect(res.statusCode).toBe(302)
  const callback = new URL(res.headers.location as string)
  return { secrets, browser, res, callback, code: callback.searchParams.get('code')! }
}

describe('starting', () => {
  it('says whether Google is available', async () => {
    expect((await app.inject({ method: 'GET', url: '/desktop-sign-in/providers' })).json()).toEqual({ google: false })
    expect((await withGoogle.inject({ method: 'GET', url: '/desktop-sign-in/providers' })).json()).toEqual({
      google: true
    })
  })

  it('sends the browser to Google and ties it to this request with a cookie', async () => {
    const { res, cookies } = await start(appSecrets())
    const google = new URL(res.headers.location as string)
    expect(google.hostname).toBe('accounts.google.com')
    expect(google.searchParams.get('redirect_uri')).toBe(`${TEST_PUBLIC_URL}/auth/callback/google`)
    expect(cookies.some((c) => c.startsWith('ekagram.desktop_sign_in='))).toBe(true)
    expect(String(res.headers['set-cookie'])).toMatch(
      /ekagram\.desktop_sign_in=[^;]+; Path=\/desktop-sign-in;[^,]*HttpOnly/
    )
  })

  it('refuses without Google configured, or with a bad port, state or challenge', async () => {
    const s = appSecrets()
    const url = (q: Record<string, string>) =>
      `/desktop-sign-in/start?${new URLSearchParams({ provider: 'google', ...q })}`
    expect(
      (await app.inject({ method: 'GET', url: url({ port: '49152', state: s.state, challenge: s.challenge }) }))
        .statusCode
    ).toBe(404)
    for (const q of [
      { port: '80', state: s.state, challenge: s.challenge },
      { port: '49152', state: 'short', challenge: s.challenge },
      { port: '49152', state: s.state, challenge: 'not-a-challenge' }
    ]) {
      expect((await withGoogle.inject({ method: 'GET', url: url(q) })).statusCode, JSON.stringify(q)).toBe(400)
    }
  })
})

describe('finishing and exchanging', () => {
  it('hands the app a code on its loopback only, signs the browser out, and creates the session on exchange', async () => {
    const { secrets, browser, res, callback, code } = await fullFlow()
    expect(callback.origin).toBe('http://127.0.0.1:49152')
    expect(callback.pathname).toBe('/callback')
    expect(callback.searchParams.get('state')).toBe(secrets.state)
    // Only a hash of the code is stored, and no session exists until it's claimed.
    const stored = await t.db.select().from(verifications).where(like(verifications.identifier, 'desktop-code:%'))
    expect(stored.some((v) => v.identifier.includes(code))).toBe(false)
    const desktopBefore = await t.db.select().from(sessions).where(eq(sessions.userAgent, DESKTOP_USER_AGENT))

    // The browser's session is over.
    expect(
      (await app.inject({ method: 'GET', url: '/me', headers: { cookie: browser.cookies.join('; ') } })).statusCode
    ).toBe(401)
    expect(String(res.headers['set-cookie'])).toContain('Max-Age=0')

    const exchanged = await exchange(code, secrets.verifier)
    expect(exchanged.statusCode).toBe(200)
    const { token, user } = exchanged.json()
    expect(user.email).toBe(browser.email)
    const me = await app.inject({ method: 'GET', url: '/me', headers: { authorization: `Bearer ${token}` } })
    expect(me.json().email).toBe(browser.email)
    const desktopAfter = await t.db.select().from(sessions).where(eq(sessions.userAgent, DESKTOP_USER_AGENT))
    expect(desktopAfter.length).toBe(desktopBefore.length + 1)

    // Single use.
    expect((await exchange(code, secrets.verifier)).statusCode).toBe(400)
  })

  it('is useless without the app’s verifier (another program catching the redirect gets nothing)', async () => {
    const { code, secrets } = await fullFlow()
    expect((await exchange(code, randomBytes(32).toString('base64url'))).statusCode).toBe(400)
    // A wrong verifier burns the code.
    expect((await exchange(code, secrets.verifier)).statusCode).toBe(400)
  })

  it('refuses an expired code', async () => {
    const { code, secrets } = await fullFlow()
    await t.db.update(verifications).set({ expiresAt: new Date(Date.now() - 1000) })
    const res = await exchange(code, secrets.verifier)
    expect(res.statusCode).toBe(400)
    expect(res.json().error.message).toMatch(/invalid or has expired/)
  })

  it('does nothing for a browser sent to finish without starting from the app', async () => {
    const browser = await signInBrowser()
    const res = await finish(browser.cookies, '?port=4444&state=AAAAAAAAAAAAAAAA')
    expect(res.statusCode).toBe(400)
    expect(res.headers.location).toBeUndefined()
    // Still signed in; no code issued.
    expect(
      (await app.inject({ method: 'GET', url: '/me', headers: { cookie: browser.cookies.join('; ') } })).statusCode
    ).toBe(200)
  })

  it('tells the waiting app when sign-in was cancelled, failed, or erred inside Better Auth', async () => {
    const cancelled = await start(appSecrets())
    const c = new URL((await finish(cancelled.cookies, '?error=access_denied')).headers.location as string)
    expect(c.searchParams.get('error')).toBe('cancelled')

    const noSession = await start(appSecrets())
    const f = new URL((await finish(noSession.cookies)).headers.location as string)
    expect(f.searchParams.get('error')).toBe('failed')
    expect(f.searchParams.has('code')).toBe(false)

    const erred = await start(appSecrets())
    const e = await withGoogle.inject({
      method: 'GET',
      url: '/desktop-sign-in/error?error=state_not_found',
      headers: { cookie: erred.cookies.join('; ') }
    })
    expect(new URL(e.headers.location as string).searchParams.get('error')).toBe('failed')
  })

  it('sends a web sign-in that erred inside Better Auth back to the web app’s sign-in page', async () => {
    const { app: web } = await createTestApp(t, {
      env: {
        GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'GOCSPX-test',
        APP_URL: 'http://web.test'
      }
    })
    try {
      const res = await web.inject({ method: 'GET', url: '/desktop-sign-in/error?error=state_not_found' })
      expect(res.statusCode).toBe(302)
      expect(res.headers.location).toBe('http://web.test/sign-in?error=failed')
    } finally {
      await web.close()
    }
  })

  it('takes the port from the recorded request, never from the URL', async () => {
    const started = await start(appSecrets(), 50000)
    const browser = await signInBrowser()
    const res = await finish([...started.cookies, ...browser.cookies], '?port=4444')
    expect(new URL(res.headers.location as string).port).toBe('50000')
  })
})

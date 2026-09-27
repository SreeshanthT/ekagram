import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import type { Account, ApiError } from '@ekagram/contract'
import { buildApp, type App } from '../app'
import { loadConfig, type Config } from '../config'
import { users } from '../db/schema'
import { createMemoryMailer } from '../mail/mailer'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { createAuth } from './auth'

const PUBLIC_URL = 'http://localhost:3000'
const PASSWORD = 'correct horse battery'

let t: TestDatabase
let app: App
let config: Config
const mailer = createMemoryMailer()

function configFor(url: string, extra: NodeJS.ProcessEnv = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: url,
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters',
    PUBLIC_URL,
    ...extra
  })
}

async function appWith(extra: NodeJS.ProcessEnv = {}) {
  const cfg = configFor(t.url, extra)
  return buildApp({ config: cfg, auth: createAuth({ config: cfg, db: t.db, mailer }) })
}

beforeAll(async () => {
  t = await createTestDatabase()
  config = configFor(t.url)
  app = await buildApp({ config, auth: createAuth({ config, db: t.db, mailer }) })
})

afterAll(async () => {
  await app?.close()
  await t?.destroy()
})

// --- helpers -------------------------------------------------------------------------------------

/** Every test uses its own client IP so the auth rate limits (keyed by IP) don't interfere. */
let ipCounter = 0
const nextIp = () => `10.0.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`

function post(url: string, payload: unknown, headers: Record<string, string> = {}, ip = nextIp()) {
  return app.inject({
    method: 'POST',
    url,
    payload: payload as Record<string, unknown>,
    remoteAddress: ip,
    headers: { origin: PUBLIC_URL, ...headers }
  })
}

const cookieHeader = (setCookie: string | string[] | undefined) =>
  ([] as string[])
    .concat(setCookie ?? [])
    .map((c) => c.split(';')[0])
    .join('; ')

/** The action link in the most recent email to `email`, as a path the app can be injected with. */
function lastLinkTo(email: string): string {
  const message = [...mailer.messages].reverse().find((m) => m.to === email)
  if (!message) throw new Error(`no email sent to ${email}`)
  const url = new URL(message.text.match(/https?:\/\/\S+/)![0])
  return url.pathname + url.search
}

const uniqueEmail = (label: string) => `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.com`

/** Signs up, follows the verification link, signs in; returns the session cookie and bearer token. */
async function registeredUser(label: string) {
  const email = uniqueEmail(label)
  const signUp = await post('/auth/sign-up/email', { email, password: PASSWORD, name: label })
  expect(signUp.statusCode).toBe(200)
  const verify = await app.inject({ method: 'GET', url: lastLinkTo(email) })
  expect(verify.statusCode).toBeLessThan(400)
  const signIn = await post('/auth/sign-in/email', { email, password: PASSWORD })
  expect(signIn.statusCode).toBe(200)
  return {
    email,
    cookie: cookieHeader(signIn.headers['set-cookie']),
    token: signIn.headers['set-auth-token'] as string
  }
}

const me = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/me', headers })

// --- tests ---------------------------------------------------------------------------------------

describe('email + password', () => {
  it('requires the email to be verified before signing in', async () => {
    const email = uniqueEmail('unverified')
    const signUp = await post('/auth/sign-up/email', { email, password: PASSWORD, name: 'Unverified' })
    expect(signUp.statusCode).toBe(200)
    expect(mailer.messages.at(-1)).toMatchObject({ to: email, subject: 'Confirm your email for Ekagram' })

    const signIn = await post('/auth/sign-in/email', { email, password: PASSWORD })
    expect(signIn.statusCode).toBe(403)
    expect(signIn.json().code).toBe('EMAIL_NOT_VERIFIED')
  })

  it('rejects passwords shorter than the minimum', async () => {
    const res = await post('/auth/sign-up/email', { email: uniqueEmail('short'), password: 'short', name: 'x' })
    expect(res.statusCode).toBe(400)
  })

  it('signs in after verification and serves /me by cookie and by bearer token', async () => {
    const user = await registeredUser('verified')

    const byCookie = await me({ cookie: user.cookie })
    expect(byCookie.statusCode).toBe(200)
    expect(byCookie.json<Account>()).toMatchObject({ email: user.email, emailVerified: true, role: 'user' })

    expect(user.token).toBeTruthy()
    const byBearer = await me({ authorization: `Bearer ${user.token}` })
    expect(byBearer.statusCode).toBe(200)
    expect(byBearer.json<Account>().email).toBe(user.email)
  })

  it('answers /me without a session with the standard 401 envelope', async () => {
    const res = await me({})
    expect(res.statusCode).toBe(401)
    expect(res.json<ApiError>().error.code).toBe('unauthorized')
    expect((await me({ authorization: 'Bearer not-a-real-token' })).statusCode).toBe(401)
  })

  it('resets a password by emailed link, revoking existing sessions', async () => {
    const user = await registeredUser('reset')
    const newPassword = 'a brand new passphrase'

    const request = await post('/auth/request-password-reset', { email: user.email, redirectTo: '/reset' })
    expect(request.statusCode).toBe(200)
    // The link carries the token in its path (/auth/reset-password/<token>?callbackURL=...).
    const token = lastLinkTo(user.email).split('/reset-password/')[1].split('?')[0]
    const reset = await post('/auth/reset-password', { token, newPassword })
    expect(reset.statusCode).toBe(200)

    expect((await me({ cookie: user.cookie })).statusCode).toBe(401)
    expect((await post('/auth/sign-in/email', { email: user.email, password: PASSWORD })).statusCode).toBe(401)
    expect((await post('/auth/sign-in/email', { email: user.email, password: newPassword })).statusCode).toBe(200)
  })

  it('does not reveal whether an email has an account when asked to reset', async () => {
    const res = await post('/auth/request-password-reset', { email: uniqueEmail('nobody'), redirectTo: '/reset' })
    expect(res.statusCode).toBe(200)
  })
})

describe('sessions', () => {
  it('lists sessions and revokes one, which signs that device out', async () => {
    const user = await registeredUser('sessions')
    const second = await post('/auth/sign-in/email', { email: user.email, password: PASSWORD })
    const secondCookie = cookieHeader(second.headers['set-cookie'])

    const listSessions = async () =>
      (await app.inject({ method: 'GET', url: '/auth/list-sessions', headers: { cookie: user.cookie } })).json<
        { token: string }[]
      >()
    // The bearer token is signed ("<session token>.<signature>"); session APIs use the raw token.
    const secondToken = (second.headers['set-auth-token'] as string).split('.')[0]
    // Verifying the email also signed in (autoSignInAfterVerification), so there are three sessions.
    const before = await listSessions()
    expect(before.map((x) => x.token)).toContain(secondToken)

    const revoke = await post('/auth/revoke-session', { token: secondToken }, { cookie: user.cookie })
    expect(revoke.statusCode).toBe(200)
    const after = await listSessions()
    expect(after).toHaveLength(before.length - 1)
    expect(after.map((x) => x.token)).not.toContain(secondToken)

    expect((await me({ cookie: secondCookie })).statusCode).toBe(401)
    expect((await me({ cookie: user.cookie })).statusCode).toBe(200)
  })

  it('signs out', async () => {
    const user = await registeredUser('signout')
    const out = await post('/auth/sign-out', {}, { cookie: user.cookie })
    expect(out.statusCode).toBe(200)
    expect((await me({ cookie: user.cookie })).statusCode).toBe(401)
  })
})

describe('abuse protection', () => {
  it('rate-limits repeated sign-in attempts from one address', async () => {
    const ip = nextIp()
    const email = uniqueEmail('bruteforce')
    const statuses: number[] = []
    for (let i = 0; i < 7; i++)
      statuses.push((await post('/auth/sign-in/email', { email, password: `guess-${i}` }, {}, ip)).statusCode)
    expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true)
    expect(statuses.at(-1)).toBe(429)
  })

  it('keys rate limits on the real client address, not a spoofed X-Forwarded-For', async () => {
    const ip = nextIp()
    const email = uniqueEmail('spoof')
    let last = 0
    for (let i = 0; i < 7; i++) {
      last = (
        await post(
          '/auth/sign-in/email',
          { email, password: `guess-${i}` },
          { 'x-forwarded-for': `203.0.113.${i}` },
          ip
        )
      ).statusCode
    }
    expect(last).toBe(429)
  })
})

describe('roles', () => {
  async function adminOnlyApp() {
    const a = await appWith()
    a.get('/admin-only', { preHandler: a.requireAdmin }, async () => ({ ok: true }))
    return a
  }

  it('lets only admins through requireAdmin', async () => {
    const user = await registeredUser('role')
    const a = await adminOnlyApp()
    try {
      const asUser = await a.inject({ method: 'GET', url: '/admin-only', headers: { cookie: user.cookie } })
      expect(asUser.statusCode).toBe(403)
      expect(asUser.json<ApiError>().error.code).toBe('forbidden')

      await t.db.update(users).set({ role: 'admin' }).where(eq(users.email, user.email))
      const asAdmin = await a.inject({ method: 'GET', url: '/admin-only', headers: { cookie: user.cookie } })
      expect(asAdmin.statusCode).toBe(200)
      expect((await me({ cookie: user.cookie })).json<Account>().role).toBe('admin')

      expect((await a.inject({ method: 'GET', url: '/admin-only' })).statusCode).toBe(401)
    } finally {
      await a.close()
    }
  })

  it('blocks banned users from signing in', async () => {
    const user = await registeredUser('banned')
    await t.db.update(users).set({ banned: true, banReason: 'test' }).where(eq(users.email, user.email))
    const signIn = await post('/auth/sign-in/email', { email: user.email, password: PASSWORD })
    expect(signIn.statusCode).toBe(403)
  })
})

describe('deployment details', () => {
  it('serves the auth routes and links under a PUBLIC_URL path prefix', async () => {
    const prefixed = configFor(t.url, { PUBLIC_URL: 'http://localhost:3000/api' })
    const a = await buildApp({ config: prefixed, auth: createAuth({ config: prefixed, db: t.db, mailer }) })
    try {
      const email = uniqueEmail('prefix')
      const res = await a.inject({
        method: 'POST',
        url: '/auth/sign-up/email',
        payload: { email, password: PASSWORD, name: 'Prefixed' },
        headers: { origin: 'http://localhost:3000' },
        remoteAddress: nextIp()
      })
      expect(res.statusCode).toBe(200)
      const link = [...mailer.messages].reverse().find((m) => m.to === email)!.text
      expect(link).toContain('http://localhost:3000/api/auth/verify-email?token=')
    } finally {
      await a.close()
    }
  })

  it("doesn't fail sign-up when email can't be sent, and reports the failure", async () => {
    const failures: string[] = []
    const failing = { send: () => Promise.reject(new Error('SMTP down')) }
    const auth = createAuth({
      config,
      db: t.db,
      mailer: failing,
      onMailError: (_err, subject) => failures.push(subject)
    })
    const a = await buildApp({ config, auth })
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/auth/sign-up/email',
        payload: { email: uniqueEmail('smtpdown'), password: PASSWORD, name: 'x' },
        headers: { origin: PUBLIC_URL },
        remoteAddress: nextIp()
      })
      expect(res.statusCode).toBe(200)
      await new Promise((r) => setTimeout(r, 50))
      expect(failures).toEqual(['Confirm your email for Ekagram'])
    } finally {
      await a.close()
    }
  })
})

describe('Google sign-in', () => {
  it('is unavailable unless configured', async () => {
    const res = await post('/auth/sign-in/social', { provider: 'google' })
    expect(res.statusCode).toBeGreaterThanOrEqual(400)
  })

  it('redirects to Google when configured', async () => {
    const a = await appWith({ GOOGLE_CLIENT_ID: 'test-client-id', GOOGLE_CLIENT_SECRET: 'test-client-secret' })
    try {
      const res = await a.inject({
        method: 'POST',
        url: '/auth/sign-in/social',
        payload: { provider: 'google', callbackURL: '/' },
        headers: { origin: PUBLIC_URL },
        remoteAddress: nextIp()
      })
      expect(res.statusCode).toBe(200)
      const { url } = res.json<{ url: string }>()
      expect(new URL(url).host).toBe('accounts.google.com')
      expect(new URL(url).searchParams.get('redirect_uri')).toBe(`${PUBLIC_URL}/auth/callback/google`)
    } finally {
      await a.close()
    }
  })
})

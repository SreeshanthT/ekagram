import { afterEach, describe, expect, it } from 'vitest'
import { buildApp, type App, type AppOptions } from './app'
import { createAuth } from './auth/auth'
import { createDatabase } from './db/client'
import { createMemoryMailer } from './mail/mailer'
import { BODY_LIMIT_BYTES, RATE_LIMITS, type RateLimits } from './security'
import { testConfig, UNUSED_DATABASE_URL } from './test/app'

const config = testConfig(UNUSED_DATABASE_URL, {
  PUBLIC_URL: 'https://api.ekagram.test',
  TRUSTED_ORIGINS: 'https://app.ekagram.test'
})
const WEB = 'https://app.ekagram.test'
const EVIL = 'https://evil.example'

let app: App | undefined
const cleanups: (() => Promise<unknown>)[] = []

afterEach(async () => {
  await app?.close()
  app = undefined
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

/** The app with a couple of plain routes, one behind a guard that counts how often it ran. */
async function start(options: Partial<AppOptions> = {}) {
  const guardCalls = { count: 0 }
  app = await buildApp({ config, ...options })
  app.get('/thing', async () => ({ ok: true }))
  app.post('/thing', async (request) => ({ received: request.body ?? null }))
  await app.register(async (guarded) => {
    guarded.addHook('onRequest', async () => {
      guardCalls.count++
    })
    guarded.get('/guarded', async () => ({ ok: true }))
  })
  return { app, guardCalls }
}

/** The complete app including the Better Auth routes; the database pool is lazy and never reached. */
async function startWithAuth(options: Partial<AppOptions> = {}) {
  const database = createDatabase(config.databaseUrl)
  cleanups.push(() => database.close())
  app = await buildApp({
    config,
    db: database.db,
    auth: createAuth({ config, db: database.db, mailer: createMemoryMailer() }),
    ...options
  })
  return app
}

const tight = (overrides: Partial<RateLimits>): RateLimits => ({ ...RATE_LIMITS, ...overrides })

describe('security headers', () => {
  it('locks down API responses', async () => {
    const { app } = await start()
    const res = await app.inject({ method: 'GET', url: '/thing' })
    expect(res.headers['content-security-policy']).toBe(
      "default-src 'none';frame-ancestors 'none';base-uri 'none';form-action 'none'"
    )
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['strict-transport-security']).toContain('max-age=')
    expect(res.headers['x-frame-options']).toBe('DENY')
    expect(res.headers['referrer-policy']).toBe('no-referrer')
    expect(res.headers['cross-origin-resource-policy']).toBe('same-site')
    expect(res.headers['x-powered-by']).toBeUndefined()
  })

  it('applies to errors too', async () => {
    const { app } = await start()
    const res = await app.inject({ method: 'GET', url: '/missing' })
    expect(res.statusCode).toBe(404)
    expect(res.headers['content-security-policy']).toContain("default-src 'none'")
  })

  it('lets the API reference page run its scripts, keeping the other headers', async () => {
    const { app } = await start()
    const res = await app.inject({ method: 'GET', url: '/docs' })
    expect(res.statusCode).toBeLessThan(400)
    expect(res.headers['content-security-policy']).toBeUndefined()
    expect(res.headers['x-content-type-options']).toBe('nosniff')
  })
})

describe('CORS', () => {
  const preflight = (app: App, origin: string) =>
    app.inject({
      method: 'OPTIONS',
      url: '/thing',
      headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' }
    })

  it('allows the trusted origins with credentials', async () => {
    const { app } = await start()
    const res = await preflight(app, WEB)
    expect(res.statusCode).toBe(204)
    expect(res.headers['access-control-allow-origin']).toBe(WEB)
    expect(res.headers['access-control-allow-credentials']).toBe('true')
    expect(res.headers['access-control-allow-methods']).toContain('PATCH')

    const get = await app.inject({ method: 'GET', url: '/thing', headers: { origin: WEB } })
    expect(get.headers['access-control-allow-origin']).toBe(WEB)
    expect(get.headers['access-control-expose-headers']).toContain('x-request-id')
    // Conditional reads (the catalog, #156): the web app sees the ETag and may send it back.
    expect(get.headers['access-control-expose-headers']).toContain('etag')
    const conditional = await app.inject({
      method: 'OPTIONS',
      url: '/thing',
      headers: {
        origin: WEB,
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'if-none-match'
      }
    })
    expect(conditional.headers['access-control-allow-headers']).toContain('if-none-match')
    expect(get.headers.vary).toContain('Origin')
  })

  it("allows the API's own origin", async () => {
    const { app } = await start()
    const res = await preflight(app, 'https://api.ekagram.test')
    expect(res.headers['access-control-allow-origin']).toBe('https://api.ekagram.test')
  })

  it('gives other origins nothing to read', async () => {
    const { app } = await start()
    for (const origin of [EVIL, 'null', 'https://app.ekagram.test.evil.example', 'http://app.ekagram.test']) {
      expect((await preflight(app, origin)).headers['access-control-allow-origin'], origin).toBeUndefined()
      const get = await app.inject({ method: 'GET', url: '/thing', headers: { origin } })
      expect(get.headers['access-control-allow-origin'], origin).toBeUndefined()
    }
  })

  it('rejects state-changing requests from other origins before they run', async () => {
    const { app } = await start()
    const res = await app.inject({ method: 'POST', url: '/thing', headers: { origin: EVIL }, payload: { a: 1 } })
    expect(res.statusCode).toBe(403)
    expect(res.json().error).toMatchObject({ code: 'forbidden', message: 'Origin not allowed' })

    const allowed = await app.inject({ method: 'POST', url: '/thing', headers: { origin: WEB }, payload: { a: 1 } })
    expect(allowed.statusCode).toBe(200)
  })

  it('counts refused cross-origin requests against the budget', async () => {
    const { app } = await start({ rateLimits: tight({ write: { max: 1, windowMs: 60_000 } }) })
    const post = () => app.inject({ method: 'POST', url: '/thing', headers: { origin: EVIL }, payload: {} })
    expect((await post()).statusCode).toBe(403)
    expect((await post()).statusCode).toBe(429)
  })

  it('leaves requests without an Origin (desktop, Android, servers) alone', async () => {
    const { app } = await start()
    const res = await app.inject({ method: 'POST', url: '/thing', payload: { a: 1 } })
    expect(res.statusCode).toBe(200)
    expect(res.headers['access-control-allow-origin']).toBeUndefined()
  })
})

describe('rate limits', () => {
  it('answers 429 in the error envelope once a budget is spent, with retry headers', async () => {
    const { app } = await start({ rateLimits: tight({ read: { max: 2, windowMs: 60_000 } }) })
    const codes = []
    for (let i = 0; i < 3; i++) codes.push((await app.inject({ method: 'GET', url: '/thing' })).statusCode)
    expect(codes).toEqual([200, 200, 429])

    const res = await app.inject({ method: 'GET', url: '/thing', headers: { origin: WEB } })
    expect(res.statusCode).toBe(429)
    expect(res.json().error).toMatchObject({ code: 'rate_limited', message: expect.stringMatching(/retry in/) })
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0)
    expect(res.headers['x-ratelimit-limit']).toBe('2')
    expect(res.headers['x-request-id']).toBeTruthy()
    // Browsers can read it (and its headers), so the web app can back off.
    expect(res.headers['access-control-allow-origin']).toBe(WEB)
  })

  it('counts reads and writes separately', async () => {
    const { app } = await start({
      rateLimits: tight({ read: { max: 1, windowMs: 60_000 }, write: { max: 1, windowMs: 60_000 } })
    })
    expect((await app.inject({ method: 'GET', url: '/thing' })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/thing' })).statusCode).toBe(429)
    expect((await app.inject({ method: 'POST', url: '/thing', payload: {} })).statusCode).toBe(200)
    expect((await app.inject({ method: 'DELETE', url: '/thing' })).statusCode).toBe(429)
  })

  it('counts each client address separately', async () => {
    const { app } = await start({ rateLimits: tight({ read: { max: 1, windowMs: 60_000 } }) })
    const from = (remoteAddress: string) => app.inject({ method: 'GET', url: '/thing', remoteAddress })
    expect((await from('203.0.113.1')).statusCode).toBe(200)
    expect((await from('203.0.113.1')).statusCode).toBe(429)
    expect((await from('203.0.113.2')).statusCode).toBe(200)
    // One IPv6 network (a /64) is one client, however many addresses it rotates through.
    expect((await from('2001:db8:0:1::1')).statusCode).toBe(200)
    expect((await from('2001:db8:0:1:ffff::2')).statusCode).toBe(429)
    expect((await from('2001:db8:0:2::1')).statusCode).toBe(200)
  })

  it('runs before route guards, so a flood costs no session lookups', async () => {
    const { app, guardCalls } = await start({ rateLimits: tight({ read: { max: 2, windowMs: 60_000 } }) })
    for (let i = 0; i < 5; i++) await app.inject({ method: 'GET', url: '/guarded' })
    expect(guardCalls.count).toBe(2)
  })

  it('limits unknown routes too', async () => {
    const { app } = await start({ rateLimits: tight({ read: { max: 1, windowMs: 60_000 } }) })
    expect((await app.inject({ method: 'GET', url: '/nope' })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: '/nope' })).statusCode).toBe(429)
  })

  it('never limits the liveness check', async () => {
    const { app } = await start({ rateLimits: tight({ read: { max: 1, windowMs: 60_000 } }) })
    for (let i = 0; i < 5; i++) expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200)
  })

  it('gives the account endpoints their own budget', async () => {
    const app = await startWithAuth({ rateLimits: tight({ auth: { max: 2, windowMs: 60_000 } }) })
    // The first two reach Better Auth (which fails here: its own rate-limit store is the database this
    // test doesn't have); the third is stopped in front of it.
    const codes = []
    for (let i = 0; i < 3; i++) codes.push((await app.inject({ method: 'GET', url: '/auth/ok' })).statusCode)
    expect(codes.slice(0, 2)).not.toContain(429)
    expect(codes[2]).toBe(429)
    expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200)
  })

  it('keeps budgets generous enough for normal use', () => {
    expect(RATE_LIMITS.read.max).toBeGreaterThanOrEqual(RATE_LIMITS.write.max)
    for (const { max, windowMs } of Object.values(RATE_LIMITS)) {
      expect(max / (windowMs / 60_000)).toBeGreaterThanOrEqual(60)
    }
  })
})

describe('body limits', () => {
  it(`rejects bodies over ${BODY_LIMIT_BYTES / 1024} KiB with 413`, async () => {
    const { app } = await start()
    const big = { data: 'x'.repeat(BODY_LIMIT_BYTES) }
    const res = await app.inject({ method: 'POST', url: '/thing', payload: big })
    expect(res.statusCode).toBe(413)
    expect(res.json().error.code).toBe('payload_too_large')

    const fits = { data: 'x'.repeat(BODY_LIMIT_BYTES - 1024) }
    expect((await app.inject({ method: 'POST', url: '/thing', payload: fits })).statusCode).toBe(200)
  })

  it('accepts much less on the account endpoints', async () => {
    const app = await startWithAuth()
    const res = await app.inject({
      method: 'POST',
      url: '/auth/sign-in/email',
      payload: { email: 'a@example.com', password: 'x'.repeat(65 * 1024) }
    })
    expect(res.statusCode).toBe(413)
  })
})

describe('authorization', () => {
  /** Routes anyone may call. Adding one here is a security decision: say why in the PR. */
  const PUBLIC = [
    /^(GET|HEAD) \/healthz$/,
    /^(GET|HEAD) \/readyz$/,
    // Better Auth's endpoints guard themselves (sign-in, sign-up, session checks, ...).
    /^(GET|HEAD|POST) \/auth\/\*$/,
    // Desktop sign-in through the browser (#187): starting it, finishing it, trading the one-time code.
    /^(GET|HEAD) \/desktop-sign-in\/(providers|start|finish|error)$/,
    /^POST \/desktop-sign-in\/exchange$/,
    // Google returns the browser here after calendar consent (#146); the state it carries says whose.
    /^(GET|HEAD) \/calendar\/google\/callback$/,
    // Google's push notifications (#146); each carries a channel token only the server can make.
    /^POST \/calendar\/google\/webhook$/,
    // Remote config (#159): every app reads it, signed in or not (an app too old to use must learn it
    // even signed out). It holds only flags and minimum versions, nothing about anyone.
    /^(GET|HEAD) \/config$/,
    // Announcements (#160): signed out too (maintenance notices reach everyone); a session, if any,
    // only narrows them to the account's plan.
    /^(GET|HEAD) \/announcements$/,
    // The catalog (#154): every app lists it, signed in or not; a Pro item's file still needs a Pro
    // account (checked in the route, tested in catalog.db.test.ts).
    /^(GET|HEAD) \/catalog$/,
    /^(GET|HEAD) \/catalog\/:id\/asset$/,
    // A sound's picture and preview: for everyone, so the picker can show and play any sound.
    /^(GET|HEAD) \/catalog\/:id\/(image|preview)$/,
    // The API reference and its assets (off in production unless DOCS_ENABLED=true).
    /^(GET|HEAD) \/docs(\/.*)?$/,
    // CORS preflights, answered by @fastify/cors without running any handler.
    /^OPTIONS \*$/
  ]

  it('rejects anonymous requests on every route that is not explicitly public', async () => {
    const routes: { method: string; url: string }[] = []
    const database = createDatabase(config.databaseUrl)
    cleanups.push(() => database.close())
    app = await buildApp({
      config,
      db: database.db,
      auth: createAuth({ config, db: database.db, mailer: createMemoryMailer() }),
      onRoute: (route) => {
        for (const method of [route.method].flat()) routes.push({ method, url: route.url })
      }
    })
    await app.ready()

    const guarded = routes.filter(({ method, url }) => !PUBLIC.some((p) => p.test(`${method} ${url}`)))
    expect(guarded.length).toBeGreaterThan(15)
    for (const { method, url } of guarded) {
      const res = await app.inject({
        method: method as 'GET',
        url: url.replace(/:\w+/g, 'some-id'),
        ...(['POST', 'PUT', 'PATCH'].includes(method) ? { payload: {} } : {})
      })
      expect(res.statusCode, `${method} ${url}`).toBe(401)
    }
  })
})

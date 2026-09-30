import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { ApiError } from '@ekagram/contract'
import { buildApp, type App } from './app'
import { testConfig, UNUSED_DATABASE_URL } from './test/app'
import { AppError } from './errors'
import type { ReadinessCheck } from './health'

const config = testConfig(UNUSED_DATABASE_URL)
let app: App | undefined

async function start(readinessChecks: ReadinessCheck[] = []) {
  app = await buildApp({ config, readinessChecks })
  return app
}

afterEach(async () => {
  await app?.close()
  app = undefined
})

describe('health checks', () => {
  it('/healthz reports ok without touching dependencies', async () => {
    const failing: ReadinessCheck = { name: 'db', check: () => Promise.reject(new Error('down')) }
    const res = await (await start([failing])).inject({ method: 'GET', url: '/healthz' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ status: 'ok' })
  })

  it('/readyz is ok when every check passes', async () => {
    const res = await (await start([{ name: 'db', check: async () => {} }])).inject({ method: 'GET', url: '/readyz' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ status: 'ok', checks: { db: 'ok' } })
  })

  it('/readyz is 503 and names the failing dependency', async () => {
    const res = await (
      await start([
        { name: 'db', check: () => Promise.reject(new Error('connection refused')) },
        { name: 'cache', check: async () => {} }
      ])
    ).inject({ method: 'GET', url: '/readyz' })
    expect(res.statusCode).toBe(503)
    expect(res.json()).toEqual({ status: 'unavailable', checks: { db: 'fail', cache: 'ok' } })
  })

  it('/readyz treats a hanging check as failed instead of hanging itself', async () => {
    const hang: ReadinessCheck = { name: 'db', check: () => new Promise(() => {}) }
    const started = Date.now()
    const res = await (await start([hang])).inject({ method: 'GET', url: '/readyz' })
    expect(res.statusCode).toBe(503)
    expect(Date.now() - started).toBeLessThan(3500)
  })
})

describe('error envelope', () => {
  async function appWithTestRoutes() {
    const a = await start()
    a.post(
      '/echo',
      { schema: { body: z.object({ title: z.string().min(1), count: z.number().int() }) } },
      async (req) => ({
        ok: req.body.title
      })
    )
    a.get('/conflict', async () => {
      throw new AppError(409, 'conflict', 'Already exists', { id: 'x' })
    })
    a.get('/boom', async () => {
      throw new Error('secret database detail')
    })
    a.get('/client-error-with-internals', async () => {
      // e.g. a library error that happens to carry a 4xx status
      throw Object.assign(new Error('SELECT * FROM users WHERE secret'), { statusCode: 404 })
    })
    a.post(
      '/nested',
      {
        schema: {
          body: z.object({
            'a/b': z.string(),
            'x.y': z.number(),
            items: z.array(z.object({ title: z.string().min(1) }))
          })
        }
      },
      async () => ({ ok: true })
    )
    a.get(
      '/search',
      { schema: { querystring: z.object({ limit: z.coerce.number().int().max(100) }) } },
      async (req) => ({
        limit: req.query.limit
      })
    )
    a.get('/bad-response', { schema: { response: { 200: z.object({ n: z.number() }) } } }, async () => ({
      n: 'not a number' as unknown as number
    }))
    return a
  }

  it('reports each invalid field for validation failures', async () => {
    const res = await (
      await appWithTestRoutes()
    ).inject({ method: 'POST', url: '/echo', payload: { title: '', count: 1.5 } })
    const body = res.json<ApiError>()
    expect(res.statusCode).toBe(400)
    expect(body.error.code).toBe('validation_failed')
    expect(body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'body.title' }),
        expect.objectContaining({ path: 'body.count' })
      ])
    )
  })

  it('reports exact path segments, even for keys containing "/" or "." and for array items', async () => {
    const res = await (
      await appWithTestRoutes()
    ).inject({
      method: 'POST',
      url: '/nested',
      payload: { 'a/b': 1, 'x.y': 'nope', items: [{ title: 'ok' }, { title: '' }] }
    })
    expect(res.statusCode).toBe(400)
    const details = res.json<ApiError>().error.details as { path: string; segments: (string | number)[] }[]
    expect(details.map((d) => d.segments)).toEqual(
      expect.arrayContaining([
        ['body', 'a/b'],
        ['body', 'x.y'],
        ['body', 'items', 1, 'title']
      ])
    )
    expect(details.find((d) => d.segments[1] === 'items')?.path).toBe('body.items.1.title')
  })

  it('validates and coerces the query string, reporting it as the querystring part', async () => {
    const app = await appWithTestRoutes()
    const ok = await app.inject({ method: 'GET', url: '/search?limit=20' })
    expect(ok.json()).toEqual({ limit: 20 })

    const bad = await app.inject({ method: 'GET', url: '/search?limit=500' })
    expect(bad.statusCode).toBe(400)
    expect((bad.json<ApiError>().error.details as { path: string }[])[0].path).toBe('querystring.limit')
  })

  it('hides the message of a 4xx error that did not come from AppError or Fastify', async () => {
    const res = await (await appWithTestRoutes()).inject({ method: 'GET', url: '/client-error-with-internals' })
    expect(res.statusCode).toBe(404)
    expect(res.json<ApiError>().error).toMatchObject({ code: 'not_found', message: 'Not found' })
    expect(res.body).not.toContain('SELECT')
  })

  it('passes AppError status, code, message and details through', async () => {
    const res = await (await appWithTestRoutes()).inject({ method: 'GET', url: '/conflict' })
    expect(res.statusCode).toBe(409)
    expect(res.json<ApiError>().error).toMatchObject({
      code: 'conflict',
      message: 'Already exists',
      details: { id: 'x' }
    })
  })

  it('hides unexpected errors behind a generic 500', async () => {
    const res = await (await appWithTestRoutes()).inject({ method: 'GET', url: '/boom' })
    expect(res.statusCode).toBe(500)
    expect(res.json<ApiError>().error).toMatchObject({ code: 'internal', message: 'Internal server error' })
    expect(res.body).not.toContain('secret database detail')
  })

  it('treats a response that breaks its own schema as a server error', async () => {
    const res = await (await appWithTestRoutes()).inject({ method: 'GET', url: '/bad-response' })
    expect(res.statusCode).toBe(500)
    expect(res.json<ApiError>().error.code).toBe('internal')
  })

  it('maps malformed JSON to bad_request', async () => {
    const res = await (
      await appWithTestRoutes()
    ).inject({
      method: 'POST',
      url: '/echo',
      headers: { 'content-type': 'application/json' },
      payload: '{"title": '
    })
    expect(res.statusCode).toBe(400)
    expect(res.json<ApiError>().error.code).toBe('bad_request')
  })

  it('maps an unsupported content type to unsupported_media_type', async () => {
    const res = await (
      await appWithTestRoutes()
    ).inject({
      method: 'POST',
      url: '/echo',
      headers: { 'content-type': 'application/xml' },
      payload: '<x/>'
    })
    expect(res.statusCode).toBe(415)
    expect(res.json<ApiError>().error.code).toBe('unsupported_media_type')
  })

  it('returns not_found for unknown routes', async () => {
    const res = await (await start()).inject({ method: 'GET', url: '/nope?x=1' })
    expect(res.statusCode).toBe(404)
    expect(res.json<ApiError>().error).toMatchObject({ code: 'not_found', message: 'Route GET /nope not found' })
  })
})

describe('request ids', () => {
  it('generates an id, returns it as x-request-id and in error bodies', async () => {
    const res = await (await start()).inject({ method: 'GET', url: '/nope' })
    const id = res.headers['x-request-id']
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(res.json<ApiError>().error.requestId).toBe(id)
  })

  it('reuses a safe incoming x-request-id', async () => {
    const res = await (
      await start()
    ).inject({ method: 'GET', url: '/healthz', headers: { 'x-request-id': 'edge-abc_123' } })
    expect(res.headers['x-request-id']).toBe('edge-abc_123')
  })

  it('replaces an unsafe incoming x-request-id instead of trusting it', async () => {
    const res = await (
      await start()
    ).inject({
      method: 'GET',
      url: '/healthz',
      headers: { 'x-request-id': 'evil\nfake log line' }
    })
    expect(res.headers['x-request-id']).not.toContain('evil')
  })
})

describe('client address behind proxies (TRUST_PROXY)', () => {
  async function ipSeen(TRUST_PROXY: string, headers: Record<string, string>) {
    app = await buildApp({ config: testConfig(UNUSED_DATABASE_URL, { TRUST_PROXY }) })
    app.get('/ip', async (request) => ({ ip: request.ip }))
    const res = await app.inject({ method: 'GET', url: '/ip', headers, remoteAddress: '10.0.0.5' })
    return res.json().ip
  }
  // The client forged the first entry; the proxy (10.0.0.5) appended the address it really saw.
  const forwarded = { 'x-forwarded-for': '198.51.100.66, 203.0.113.9' }

  it('uses the socket address when proxies are not trusted', async () => {
    expect(await ipSeen('false', forwarded)).toBe('10.0.0.5')
  })

  it('with a hop count, takes the address the nearest proxy saw, not what the client claimed', async () => {
    expect(await ipSeen('1', forwarded)).toBe('203.0.113.9')
  })

  it('with trusted addresses, believes only those proxies', async () => {
    expect(await ipSeen('10.0.0.0/8', forwarded)).toBe('203.0.113.9')
    expect(await ipSeen('192.168.0.0/16', forwarded)).toBe('10.0.0.5')
  })
})

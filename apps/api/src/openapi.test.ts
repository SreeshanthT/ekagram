import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp, type App } from './app'
import { createAuth } from './auth/auth'
import { loadConfig } from './config'
import { createDatabase } from './db/client'
import { createMemoryMailer } from './mail/mailer'
import { ROUTE_DOCS } from './openapi-spec'

type Spec = { paths: Record<string, Record<string, { operationId?: string; summary?: string; security?: unknown[] }>> }

// Builds the complete app without a database connection (the pool is lazy), like `npm run openapi`.
async function fullApp(extra: NodeJS.ProcessEnv = {}) {
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://unused:unused@127.0.0.1:1/unused',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters',
    ...extra
  })
  const database = createDatabase(config.databaseUrl)
  const app = await buildApp({
    config,
    db: database.db,
    auth: createAuth({ config, db: database.db, mailer: createMemoryMailer() })
  })
  return { app, close: async () => (await app.close(), await database.close()) }
}

let full: Awaited<ReturnType<typeof fullApp>>
let spec: Spec

beforeAll(async () => {
  full = await fullApp()
  await full.app.ready()
  spec = full.app.swagger() as unknown as Spec
})

afterAll(async () => {
  await full?.close()
})

const operations = () =>
  Object.entries(spec.paths).flatMap(([path, ops]) => Object.entries(ops).map(([method, op]) => ({ path, method, op })))

describe('OpenAPI document', () => {
  it('gives every operation a unique operationId and a summary', () => {
    const ids = operations().map(({ op }) => op.operationId)
    expect(ids.every(Boolean)).toBe(true)
    expect(new Set(ids).size).toBe(ids.length)
    expect(operations().every(({ op }) => !!op.summary)).toBe(true)
  })

  it('documents exactly the routes listed in ROUTE_DOCS (no stale entries)', () => {
    const inSpec = operations()
      .map(({ path, method }) => `${method.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ':$1')}`)
      .sort()
    expect(inSpec).toEqual(Object.keys(ROUTE_DOCS).sort())
  })

  it('marks which operations need a signed-in user', () => {
    for (const { path, method, op } of operations()) {
      const key = `${method.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ':$1')}`
      expect(op.security, key).toEqual(ROUTE_DOCS[key].signedIn ? expect.arrayContaining([{ bearerAuth: [] }]) : [])
    }
  })

  it('keeps Better Auth and HEAD routes out of the spec', () => {
    expect(Object.keys(spec.paths).some((p) => p.startsWith('/auth'))).toBe(false)
    expect(operations().some(({ method }) => method === 'head')).toBe(false)
  })

  it('matches the committed openapi.json (run `npm run openapi -w @ekagram/api` after changing routes)', () => {
    const committed = JSON.parse(readFileSync(fileURLToPath(new URL('../openapi.json', import.meta.url)), 'utf8'))
    expect(committed).toEqual(JSON.parse(JSON.stringify(spec)))
  })
})

describe('/docs', () => {
  const get = (app: App, url: string) => app.inject({ method: 'GET', url })

  it('serves the API reference when enabled', async () => {
    const res = await get(full.app, '/docs')
    expect(res.statusCode).toBeLessThan(400)
  })

  it('is off in production unless DOCS_ENABLED=true', async () => {
    const prod = await fullApp({
      NODE_ENV: 'production',
      SMTP_URL: 'smtp://localhost:1025',
      PUBLIC_URL: 'https://api.example.test'
    })
    try {
      expect((await get(prod.app, '/docs')).statusCode).toBe(404)
    } finally {
      await prod.close()
    }
  })
})

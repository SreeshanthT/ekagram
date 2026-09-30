import { buildApp, type AppOptions } from '../app'
import { createAuth } from '../auth/auth'
import { loadConfig, type Config } from '../config'
import type { Db } from '../db/client'
import { createMemoryMailer } from '../mail/mailer'
import type { RateLimits } from '../security'

type MemoryMailer = ReturnType<typeof createMemoryMailer>

export const TEST_PUBLIC_URL = 'http://localhost:3000'

/** For apps that never reach a database (the pool connects lazily): unit tests. */
export const UNUSED_DATABASE_URL = 'postgres://unused:unused@127.0.0.1:1/unused'

/** Every app.inject() comes from the same address, so test apps get budgets no suite will reach.
 *  Rate-limit tests pass their own `rateLimits`. */
export const TEST_RATE_LIMITS: RateLimits = {
  auth: { max: 100_000, windowMs: 60_000 },
  read: { max: 100_000, windowMs: 60_000 },
  write: { max: 100_000, windowMs: 60_000 }
}

/** Test configuration: silent logs, a fixed secret and PUBLIC_URL; `extra` overrides any variable. */
export function testConfig(databaseUrl: string, extra: NodeJS.ProcessEnv = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: databaseUrl,
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters',
    PUBLIC_URL: TEST_PUBLIC_URL,
    ...extra
  })
}

export interface TestAppOptions extends Partial<Omit<AppOptions, 'config' | 'db' | 'auth'>> {
  /** Environment overrides, see testConfig. */
  env?: NodeJS.ProcessEnv
  /** Collects outgoing email; a fresh one by default. */
  mailer?: MemoryMailer
}

/**
 * The complete app (accounts and every resource) on a test database, the way production wires it.
 * Close it in afterAll. Pair with the factories in ./factories to set up users and data directly.
 */
export async function createTestApp(database: { db: Db; url: string }, options: TestAppOptions = {}) {
  const { env, mailer = createMemoryMailer(), rateLimits = TEST_RATE_LIMITS, ...appOptions } = options
  const config = testConfig(database.url, env)
  const app = await buildApp({
    config,
    db: database.db,
    auth: createAuth({ config, db: database.db, mailer }),
    rateLimits,
    ...appOptions
  })
  return { app, config, mailer }
}

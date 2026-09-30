import { buildApp, type AppOptions } from '../app'
import { createAuth } from '../auth/auth'
import { loadConfig, type Config } from '../config'
import type { Db } from '../db/client'
import { createMemoryMailer } from '../mail/mailer'

type MemoryMailer = ReturnType<typeof createMemoryMailer>

export const TEST_PUBLIC_URL = 'http://localhost:3000'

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
  const { env, mailer = createMemoryMailer(), ...appOptions } = options
  const config = testConfig(database.url, env)
  const app = await buildApp({
    config,
    db: database.db,
    auth: createAuth({ config, db: database.db, mailer }),
    ...appOptions
  })
  return { app, config, mailer }
}

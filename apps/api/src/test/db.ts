import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { inject } from 'vitest'
import { createDatabase, type Database } from '../db/client'

export interface TestDatabase extends Database {
  url: string
  /** Closes the pool and drops the database. */
  destroy: () => Promise<void>
}

async function withAdmin<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: inject('pgAdminUrl') })
  await client.connect()
  try {
    return await fn(client)
  } finally {
    await client.end()
  }
}

/**
 * A fresh, fully migrated database for one test file: cloned from the template the global setup
 * migrated, which takes milliseconds. Use in `beforeAll`, and call `destroy()` in `afterAll`.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
  const name = `test_${randomUUID().replaceAll('-', '')}`
  await withAdmin((c) => c.query(`CREATE DATABASE "${name}" TEMPLATE "${inject('pgTemplateDb')}"`))

  const url = new URL(inject('pgAdminUrl'))
  url.pathname = `/${name}`
  const database = createDatabase(url.toString(), { max: 4 })

  return {
    ...database,
    url: url.toString(),
    destroy: async () => {
      await database.close()
      await withAdmin((c) => c.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`))
    }
  }
}

import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import type { ReadinessCheck } from '../health'
import * as schema from './schema'

export type Db = ReturnType<typeof drizzle<typeof schema>>

export interface Database {
  db: Db
  pool: pg.Pool
  close: () => Promise<void>
}

export interface DatabaseOptions {
  /** Maximum pooled connections. */
  max?: number
  /** Called when an idle pooled connection fails (e.g. the server restarts); must not throw. */
  onIdleError?: (err: Error) => void
}

/** A connection pool plus the Drizzle client over it. Connections open lazily, on first query. */
export function createDatabase(url: string, { max = 10, onIdleError }: DatabaseOptions = {}): Database {
  const pool = new pg.Pool({ connectionString: url, max })
  // Without a listener, an error on an idle client (network blip, server restart) crashes the process.
  pool.on('error', (err) => onIdleError?.(err))
  const db = drizzle(pool, { schema })
  return { db, pool, close: () => pool.end() }
}

/** Applies every pending migration in `migrationsFolder` (drizzle-kit output), in order. */
export async function runMigrations(db: Db, migrationsFolder: string): Promise<void> {
  await migrate(db, { migrationsFolder })
}

export function databaseReadinessCheck(pool: pg.Pool): ReadinessCheck {
  return {
    name: 'database',
    check: async () => {
      await pool.query('select 1')
    }
  }
}

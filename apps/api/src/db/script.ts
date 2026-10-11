import { ConfigError, loadDatabaseConfig } from '../config'
import { createDatabase, type Db } from './client'

/**
 * Runs a command-line script against the database (migrate, seed, admin:grant): one connection,
 * closed after; a configuration problem is listed plainly, anything else printed; either exits 1.
 * The script sets process.exitCode for its own failures.
 */
export function runDatabaseScript(run: (db: Db, config: ReturnType<typeof loadDatabaseConfig>) => Promise<void>): void {
  const main = async () => {
    const config = loadDatabaseConfig()
    const database = createDatabase(config.databaseUrl, { max: 1 })
    try {
      await run(database.db, config)
    } finally {
      await database.close()
    }
  }
  main().catch((err: unknown) => {
    console.error(err instanceof ConfigError ? err.message : err)
    process.exit(1)
  })
}

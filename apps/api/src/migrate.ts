import { fileURLToPath } from 'node:url'
import { ConfigError, loadDatabaseConfig } from './config'
import { createDatabase, runMigrations } from './db/client'

/** apps/api/drizzle, whether this runs from source (src/) or from the bundle (dist/). */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../drizzle', import.meta.url))

// Applies pending migrations and exits. Run before starting a new version of the API: locally with
// `npm run db:migrate -w @ekagram/api`, in production as the deploy's release command
// (`node dist/migrate.js`), so a failed migration stops the release before traffic moves.
async function main() {
  const { databaseUrl } = loadDatabaseConfig()
  const database = createDatabase(databaseUrl, { max: 1 })
  try {
    await runMigrations(database.db, MIGRATIONS_FOLDER)
    console.log('Migrations applied')
  } finally {
    await database.close()
  }
}

main().catch((err) => {
  console.error(err instanceof ConfigError ? err.message : err)
  process.exit(1)
})

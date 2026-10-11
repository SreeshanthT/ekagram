import { fileURLToPath } from 'node:url'
import { runMigrations } from './db/client'
import { runDatabaseScript } from './db/script'

/** apps/api/drizzle, whether this runs from source (src/) or from the bundle (dist/). */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../drizzle', import.meta.url))

// Applies pending migrations and exits. Run before starting a new version of the API: locally with
// `npm run db:migrate -w @ekagram/api`, in production as the deploy's release command
// (`node dist/migrate.js`), so a failed migration stops the release before traffic moves.
runDatabaseScript(async (db) => {
  await runMigrations(db, MIGRATIONS_FOLDER)
  console.log('Migrations applied')
})

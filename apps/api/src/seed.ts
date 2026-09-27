import { ConfigError, loadDatabaseConfig } from './config'
import { createDatabase } from './db/client'
import { DEMO_EMAIL, DEMO_PASSWORD, seedDemoData } from './db/seed'

// Loads demo data for local development: `npm run db:seed -w @ekagram/api` (after db:migrate).
// Never run against production - it refuses when NODE_ENV=production.
async function main() {
  const config = loadDatabaseConfig()
  if (config.env === 'production') throw new Error('Refusing to seed demo data with NODE_ENV=production')
  const database = createDatabase(config.databaseUrl, { max: 1 })
  try {
    await seedDemoData(database.db)
    console.log(`Demo data ready - sign in as ${DEMO_EMAIL} / ${DEMO_PASSWORD}`)
  } finally {
    await database.close()
  }
}

main().catch((err) => {
  console.error(err instanceof ConfigError ? err.message : err)
  process.exit(1)
})

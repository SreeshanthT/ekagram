import { ConfigError, loadConfig } from './config'
import { createDatabase } from './db/client'
import { DEMO_USER_ID, seedDemoData } from './db/seed'

// Loads demo data for local development: `npm run db:seed -w @ekagram/api` (after db:migrate).
// Never run against production - it refuses when NODE_ENV=production.
async function main() {
  const config = loadConfig()
  if (config.env === 'production') throw new Error('Refusing to seed demo data with NODE_ENV=production')
  const database = createDatabase(config.databaseUrl, { max: 1 })
  try {
    await seedDemoData(database.db)
    console.log(`Demo data ready for user "${DEMO_USER_ID}"`)
  } finally {
    await database.close()
  }
}

main().catch((err) => {
  console.error(err instanceof ConfigError ? err.message : err)
  process.exit(1)
})

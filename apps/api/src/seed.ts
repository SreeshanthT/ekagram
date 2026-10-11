import { runDatabaseScript } from './db/script'
import { DEMO_EMAIL, DEMO_PASSWORD, seedDemoData } from './db/seed'

// Loads demo data for local development: `npm run db:seed -w @ekagram/api` (after db:migrate).
// Never run against production - it refuses when NODE_ENV=production.
runDatabaseScript(async (db, config) => {
  if (config.env === 'production') throw new Error('Refusing to seed demo data with NODE_ENV=production')
  await seedDemoData(db)
  console.log(`Demo data ready - sign in as ${DEMO_EMAIL} / ${DEMO_PASSWORD}`)
})

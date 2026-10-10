import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildApp } from './app'
import { createSyncHub } from './sync/live'
import { createAuth } from './auth/auth'
import { loadConfig } from './config'
import { createDatabase } from './db/client'
import { createMemoryMailer } from './mail/mailer'

/** apps/api/openapi.json - committed, published by CI, and the input for generated clients. */
const OUTPUT = fileURLToPath(new URL('../openapi.json', import.meta.url))

/**
 * Writes the OpenAPI document for every route. Builds the full app with placeholder settings; nothing
 * connects to a database (the pool is lazy) or sends mail. Run after changing a route or a schema:
 * `npm run openapi -w @ekagram/api`. CI fails if the committed file is out of date.
 */
async function main() {
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://openapi:openapi@127.0.0.1:1/openapi',
    BETTER_AUTH_SECRET: 'openapi-generation-placeholder-secret-0000',
    PUBLIC_URL: 'http://localhost:3000',
    DOCS_ENABLED: 'false'
  })
  const database = createDatabase(config.databaseUrl)
  const auth = createAuth({ config, db: database.db, mailer: createMemoryMailer() })
  // With a hub, so GET /sync/events is in the spec (#245).
  const app = await buildApp({ config, auth, db: database.db, live: { hub: createSyncHub() } })
  try {
    await app.ready()
    writeFileSync(OUTPUT, `${JSON.stringify(app.swagger(), null, 2)}\n`)
    console.log(`Wrote ${OUTPUT}`)
  } finally {
    await app.close()
    await database.close()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

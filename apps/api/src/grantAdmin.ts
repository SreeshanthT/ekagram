import { setAdminRole } from './admin/grant'
import { ConfigError, loadDatabaseConfig } from './config'
import { createDatabase } from './db/client'

// Gives an account the admin role (#263), or takes it away with --revoke:
//   npm run admin:grant -- you@example.com            (local, with apps/api/.env)
//   node dist/grantAdmin.js you@example.com --revoke  (the API image, against its DATABASE_URL)
// The account must exist (sign up in the app first).
async function main() {
  const args = process.argv.slice(2)
  const revoke = args.includes('--revoke')
  const emails = args.filter((a) => !a.startsWith('--'))
  if (emails.length !== 1 || !emails[0]!.includes('@')) {
    console.error('Usage: admin:grant <email> [--revoke]')
    process.exit(2)
  }
  const database = createDatabase(loadDatabaseConfig().databaseUrl, { max: 1 })
  try {
    const outcome = await setAdminRole(database.db, emails[0]!, !revoke)
    if (outcome.result === 'not_found') {
      console.error(`No account with the email ${emails[0]}. Sign up in the app first.`)
      process.exitCode = 1
    } else if (outcome.result === 'unchanged') {
      console.log(`${outcome.email} is already ${revoke ? 'not an admin' : 'an admin'}.`)
    } else {
      console.log(
        revoke
          ? `${outcome.email} is no longer an admin.`
          : `${outcome.email} is now an admin. Sign in to the admin dashboard with this account.`
      )
    }
  } finally {
    await database.close()
  }
}

main().catch((err) => {
  console.error(err instanceof ConfigError ? err.message : err)
  process.exit(1)
})

import { setAdminRole, type GrantOutcome } from './admin/grant'
import { runDatabaseScript } from './db/script'

// Gives an account the admin role (#263), or takes it away with --revoke:
//   npm run admin:grant -- you@example.com            (local, with apps/api/.env)
//   node dist/grantAdmin.js you@example.com --revoke  (the API image, against its DATABASE_URL)
// The account must exist and have its email verified (sign up in the app first).
const USAGE = 'Usage: admin:grant <email> [--revoke]   (in the API image: node dist/grantAdmin.js <email> [--revoke])'
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const args = process.argv.slice(2)
const flags = args.filter((a) => a.startsWith('-'))
const emails = args.filter((a) => !a.startsWith('-'))
// Anything but exactly one email and, at most, --revoke: a mistyped flag must never grant instead.
if (emails.length !== 1 || !EMAIL.test(emails[0]!) || flags.some((f) => f !== '--revoke')) {
  console.error(USAGE)
  process.exit(2)
}
const email = emails[0]!
const revoke = flags.includes('--revoke')

const REFUSED: Record<Exclude<GrantOutcome['result'], 'granted' | 'revoked' | 'unchanged'>, string> = {
  not_found: `No account with the email ${email}. Sign up in the app first.`,
  not_verified: `${email} hasn't verified its email yet. Verify it first, so the role goes to whoever owns the address.`,
  suspended: `${email} is suspended. Restore it first.`,
  deleting: `${email} is scheduled for deletion.`,
  last_admin: `${email} is the only admin. Make another admin first, so the dashboard isn't left without one.`
}

runDatabaseScript(async (db) => {
  const outcome = await setAdminRole(db, email, !revoke)
  if (outcome.result in REFUSED) {
    console.error(REFUSED[outcome.result as keyof typeof REFUSED])
    process.exitCode = 1
  } else if (outcome.result === 'unchanged') {
    console.log(`${email} is already ${revoke ? 'not an admin' : 'an admin'}.`)
  } else {
    console.log(
      revoke
        ? `${email} is no longer an admin.`
        : `${email} is now an admin. Sign in to the admin dashboard with this account.`
    )
  }
})

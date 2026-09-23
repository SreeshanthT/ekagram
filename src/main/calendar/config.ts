import { app } from 'electron'
import { join } from 'path'
import { log } from '../logger'

let envLoaded = false

function tryLoadEnvFile(path: string): void {
  try {
    process.loadEnvFile(path)
  } catch {
    // Missing file is the common case (most runs never need these values) - nothing to do.
  }
}

/** Loads `.env.local` (git-ignored) once, if present, from either of two places:
 *  - the project root (`app.getAppPath()` in dev - convenient while developing)
 *  - the userData directory (stable across a packaged build/update, and outside the asar, so it's
 *    the one place a genuinely installed build can read a locally-supplied OAuth client from). */
function loadEnvOnce(): void {
  if (envLoaded) return
  envLoaded = true
  tryLoadEnvFile(join(app.getAppPath(), '.env.local'))
  tryLoadEnvFile(join(app.getPath('userData'), '.env.local'))
}

export interface GoogleOAuthConfig {
  clientId: string
  clientSecret: string
}

/** Google issues a client_id/client_secret pair for "Desktop app" OAuth clients; Google's own docs
 *  say this secret isn't confidential for that client type (https://developers.google.com/identity/protocols/oauth2/native-app),
 *  but it still isn't hardcoded into this public repo - each build supplies its own via `.env.local`. */
export function getGoogleOAuthConfig(): GoogleOAuthConfig | null {
  loadEnvOnce()
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET
  if (!clientId || !clientSecret) {
    log.warn('Google Calendar sync: GOOGLE_OAUTH_CLIENT_ID/GOOGLE_OAUTH_CLIENT_SECRET are not configured')
    return null
  }
  return { clientId, clientSecret }
}

import { createHash, randomBytes } from 'node:crypto'
import type { Config, GoogleEndpoints } from '../config'

// Google's OAuth for calendar access (#146), separate from Google sign-in: it asks for calendar
// permission only when someone connects their calendar, with offline access (a refresh token, so the
// server can sync while no app is open) and PKCE.

/** Events on any of the person's calendars, and calendars Ekagram creates (the one for tasks) - not
 *  the rest of their calendars. `openid email` names the Google account in Settings. */
export const CALENDAR_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.app.created'
]
/** Without these the connection can't work: Google lets people untick them on the consent page. */
const REQUIRED_SCOPES = CALENDAR_SCOPES.slice(2)

export interface GoogleClient {
  clientId: string
  clientSecret: string
  endpoints: GoogleEndpoints
  /** Where Google sends the browser back to. */
  redirectUri: string
  fetch?: typeof fetch
}

export const CALLBACK_PATH = '/calendar/google/callback'

/** The server's Google client for calendar access, or null without Google credentials. */
export function googleClient(config: Config): GoogleClient | null {
  if (!config.google) return null
  return {
    ...config.google,
    endpoints: config.googleEndpoints,
    redirectUri: `${config.publicUrl}${CALLBACK_PATH}`
  }
}

export interface GoogleTokens {
  accessToken: string
  expiresAt: Date
  refreshToken: string | null
  scope: string
  email: string | null
}

/** Google refused a refresh token (revoked, expired, or the password changed): connect again. */
export class GoogleGrantError extends Error {
  constructor(message = 'Google no longer accepts Ekagram’s permission') {
    super(message)
    this.name = 'GoogleGrantError'
  }
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

export function consentUrl(client: GoogleClient, state: string, challenge: string, loginHint?: string): string {
  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    response_type: 'code',
    scope: CALENDAR_SCOPES.join(' '),
    access_type: 'offline',
    // Always ask, so Google always returns a refresh token (it doesn't on a repeat consent otherwise).
    prompt: 'consent',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256'
  })
  if (loginHint) params.set('login_hint', loginHint)
  return `${client.endpoints.auth}?${params}`
}

/** The account's address from Google's ID token (only shown; the token came straight from Google). */
function emailFromIdToken(idToken: unknown): string | null {
  if (typeof idToken !== 'string') return null
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8'))
    return typeof payload?.email === 'string' ? payload.email : null
  } catch {
    return null
  }
}

async function tokenRequest(client: GoogleClient, body: Record<string, string>): Promise<GoogleTokens> {
  const res = await (client.fetch ?? fetch)(client.endpoints.token, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: client.clientId, client_secret: client.clientSecret, ...body }),
    signal: AbortSignal.timeout(15_000)
  })
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    if (json.error === 'invalid_grant') throw new GoogleGrantError()
    throw new Error(`Google's token endpoint answered ${res.status} (${String(json.error ?? 'no error code')})`)
  }
  if (typeof json.access_token !== 'string') throw new Error('Google returned no access token')
  return {
    accessToken: json.access_token,
    expiresAt: new Date(Date.now() + Number(json.expires_in ?? 3600) * 1000),
    refreshToken: typeof json.refresh_token === 'string' ? json.refresh_token : null,
    scope: typeof json.scope === 'string' ? json.scope : '',
    email: emailFromIdToken(json.id_token)
  }
}

export function exchangeCode(client: GoogleClient, code: string, verifier: string): Promise<GoogleTokens> {
  return tokenRequest(client, {
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: client.redirectUri
  })
}

export function refreshAccessToken(client: GoogleClient, refreshToken: string): Promise<GoogleTokens> {
  return tokenRequest(client, { grant_type: 'refresh_token', refresh_token: refreshToken })
}

/** Ends Ekagram's access at Google. Best effort: an already-revoked token is fine. */
export async function revokeToken(client: GoogleClient, token: string): Promise<void> {
  await (client.fetch ?? fetch)(client.endpoints.revoke, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }),
    signal: AbortSignal.timeout(15_000)
  })
}

export const hasCalendarScopes = (scope: string): boolean => {
  const granted = new Set(scope.split(/\s+/))
  return REQUIRED_SCOPES.every((s) => granted.has(s))
}

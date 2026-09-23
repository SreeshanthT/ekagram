import { randomBytes, createHash } from 'crypto'
import http from 'http'
import type { AddressInfo } from 'net'
import { safeStorage, shell } from 'electron'
import { log } from '../logger'
import type { GoogleOAuthConfig } from './config'

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
const REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke'
const SCOPE = 'https://www.googleapis.com/auth/calendar'
const FLOW_TIMEOUT_MS = 5 * 60 * 1000

export interface TokenSet {
  accessToken: string
  refreshToken: string
  /** epoch ms */
  expiresAt: number
}

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function generatePkce(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32))
  const challenge = base64url(createHash('sha256').update(verifier).digest())
  return { verifier, challenge }
}

/** Binds a short-lived HTTP server to an OS-assigned 127.0.0.1 port to catch Google's OAuth
 *  redirect. Closes itself after handling exactly one request, or after FLOW_TIMEOUT_MS if the
 *  user never completes the browser flow - it never stays listening longer than that. */
async function startLoopbackServer(
  expectedState: string
): Promise<{ redirectUri: string; codePromise: Promise<string> }> {
  let resolveCode!: (code: string) => void
  let rejectCode!: (err: Error) => void
  const codePromise = new Promise<string>((resolve, reject) => {
    resolveCode = resolve
    rejectCode = reject
  })

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname !== '/oauth2callback') {
      res.writeHead(404).end()
      return
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end('<html><body>You can close this tab and return to Ekagram.</body></html>')

    clearTimeout(timeout)
    server.close()

    const error = url.searchParams.get('error')
    const returnedState = url.searchParams.get('state')
    const code = url.searchParams.get('code')

    if (error) rejectCode(new Error(`Google denied access: ${error}`))
    else if (returnedState !== expectedState) rejectCode(new Error('OAuth state mismatch - aborting sign-in'))
    else if (!code) rejectCode(new Error('Google redirect had no authorization code'))
    else resolveCode(code)
  })

  const timeout = setTimeout(() => {
    server.close()
    rejectCode(new Error('Timed out waiting for Google sign-in'))
  }, FLOW_TIMEOUT_MS)
  timeout.unref()

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo | null
  if (!address) throw new Error('Failed to start local OAuth listener')

  return { redirectUri: `http://127.0.0.1:${address.port}/oauth2callback`, codePromise }
}

/** Runs Google's installed-app OAuth flow end to end: opens the system browser for consent,
 *  catches the redirect on a loopback listener, and exchanges the code for tokens. */
export async function runOAuthFlow(config: GoogleOAuthConfig): Promise<TokenSet> {
  const { verifier, challenge } = generatePkce()
  const state = base64url(randomBytes(16))

  const { redirectUri, codePromise } = await startLoopbackServer(state)

  const authUrl = new URL(AUTH_ENDPOINT)
  authUrl.searchParams.set('client_id', config.clientId)
  authUrl.searchParams.set('redirect_uri', redirectUri)
  authUrl.searchParams.set('response_type', 'code')
  authUrl.searchParams.set('scope', SCOPE)
  authUrl.searchParams.set('access_type', 'offline')
  // Forces Google to re-issue a refresh_token even if this app was already authorized before -
  // without it, a reconnect after a prior disconnect can come back with no refresh_token at all.
  authUrl.searchParams.set('prompt', 'consent')
  authUrl.searchParams.set('state', state)
  authUrl.searchParams.set('code_challenge', challenge)
  authUrl.searchParams.set('code_challenge_method', 'S256')

  await shell.openExternal(authUrl.toString())

  const code = await codePromise

  const tokenRes = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      code_verifier: verifier,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri
    })
  })
  if (!tokenRes.ok) throw new Error(`Google token exchange failed (${tokenRes.status}): ${await tokenRes.text()}`)

  const json = (await tokenRes.json()) as { access_token: string; refresh_token?: string; expires_in: number }
  if (!json.refresh_token) {
    throw new Error(
      'Google did not return a refresh token. Try removing Ekagram from https://myaccount.google.com/permissions and connecting again.'
    )
  }

  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt: Date.now() + json.expires_in * 1000
  }
}

export async function refreshAccessToken(config: GoogleOAuthConfig, refreshToken: string): Promise<TokenSet> {
  const res = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token'
    })
  })
  if (!res.ok) throw new Error(`Google token refresh failed (${res.status}): ${await res.text()}`)

  const json = (await res.json()) as { access_token: string; refresh_token?: string; expires_in: number }
  return {
    accessToken: json.access_token,
    // Google doesn't always return a new refresh_token on refresh - keep the existing one when absent.
    refreshToken: json.refresh_token ?? refreshToken,
    expiresAt: Date.now() + json.expires_in * 1000
  }
}

/** Best-effort: failure here doesn't block clearing local state, since the user's intent
 *  (disconnect) should always succeed locally even if Google's revoke endpoint is unreachable. */
export async function revokeToken(token: string): Promise<void> {
  try {
    await fetch(REVOKE_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token })
    })
  } catch (err) {
    log.warn('Failed to revoke Google Calendar token with Google (clearing local state anyway)', err)
  }
}

export function isTokenEncryptionAvailable(): boolean {
  return safeStorage.isEncryptionAvailable()
}

export function encryptTokenSet(tokens: TokenSet): string {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error(
      'OS-level credential encryption is unavailable on this system - cannot store Google Calendar tokens safely'
    )
  }
  return safeStorage.encryptString(JSON.stringify(tokens)).toString('base64')
}

export function decryptTokenSet(encrypted: string): TokenSet {
  return JSON.parse(safeStorage.decryptString(Buffer.from(encrypted, 'base64'))) as TokenSet
}

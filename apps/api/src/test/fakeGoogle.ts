import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

// A stand-in for Google's OAuth endpoints (#146), for tests and local runs (GOOGLE_ENDPOINTS_URL). Its
// consent page approves at once, so a browser driven through the real flow comes straight back; tests
// can also say what the next consent grants.

export interface FakeConsent {
  /** The scopes granted (default: everything asked for). */
  scope?: string
  email?: string
  /** Leave out the refresh token, as Google does on a repeat consent without prompt=consent. */
  noRefreshToken?: boolean
}

export interface FakeGoogle {
  url: string
  /** What the next consent grants. */
  nextConsent: FakeConsent
  /** Refresh tokens issued and not revoked. */
  liveRefreshTokens(): string[]
  /** Every token revoked (refresh or access). */
  revoked: string[]
  close(): Promise<void>
}

const random = () => randomBytes(16).toString('hex')

async function readBody(req: IncomingMessage): Promise<string> {
  let body = ''
  for await (const chunk of req) body += chunk
  return body
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

const idToken = (email: string) =>
  ['e30', Buffer.from(JSON.stringify({ email })).toString('base64url'), 'sig'].join('.')

export async function startFakeGoogle(port = 0): Promise<FakeGoogle> {
  const codes = new Map<string, { challenge: string; redirectUri: string; consent: FakeConsent; scope: string }>()
  const refreshTokens = new Map<string, { scope: string; email: string }>()
  const accessTokens = new Map<string, string>()
  const newAccessToken = (email: string) => {
    const token = `access-${random()}`
    accessTokens.set(token, email)
    return token
  }
  const revoked: string[] = []
  const fake: Omit<FakeGoogle, 'url' | 'close'> = {
    nextConsent: {},
    liveRefreshTokens: () => [...refreshTokens.keys()],
    revoked
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://fake')
    const form = req.method === 'POST' ? new URLSearchParams(await readBody(req)) : new URLSearchParams()

    // The consent page: approves straight away.
    if (req.method === 'GET' && url.pathname === '/o/oauth2/v2/auth') {
      const code = random()
      const consent = fake.nextConsent
      fake.nextConsent = {}
      codes.set(code, {
        challenge: url.searchParams.get('code_challenge') ?? '',
        redirectUri: url.searchParams.get('redirect_uri') ?? '',
        consent,
        scope: consent.scope ?? url.searchParams.get('scope') ?? ''
      })
      const back = new URL(url.searchParams.get('redirect_uri') ?? '')
      back.searchParams.set('code', code)
      back.searchParams.set('state', url.searchParams.get('state') ?? '')
      res.writeHead(302, { location: back.toString() })
      return res.end()
    }

    if (req.method === 'POST' && url.pathname === '/token') {
      if (form.get('grant_type') === 'authorization_code') {
        const grant = codes.get(form.get('code') ?? '')
        codes.delete(form.get('code') ?? '')
        const verifier = form.get('code_verifier') ?? ''
        const challenge = createHash('sha256').update(verifier).digest('base64url')
        if (!grant || grant.challenge !== challenge || grant.redirectUri !== form.get('redirect_uri')) {
          return json(res, 400, { error: 'invalid_grant' })
        }
        const email = grant.consent.email ?? 'person@gmail.test'
        const refreshToken = grant.consent.noRefreshToken ? undefined : `refresh-${random()}`
        if (refreshToken) refreshTokens.set(refreshToken, { scope: grant.scope, email })
        return json(res, 200, {
          access_token: newAccessToken(email),
          expires_in: 3599,
          refresh_token: refreshToken,
          scope: grant.scope,
          id_token: idToken(email),
          token_type: 'Bearer'
        })
      }
      if (form.get('grant_type') === 'refresh_token') {
        const grant = refreshTokens.get(form.get('refresh_token') ?? '')
        if (!grant) return json(res, 400, { error: 'invalid_grant' })
        return json(res, 200, { access_token: newAccessToken(grant.email), expires_in: 3599, scope: grant.scope })
      }
      return json(res, 400, { error: 'unsupported_grant_type' })
    }

    if (req.method === 'POST' && url.pathname === '/revoke') {
      // As Google does: revoking any token ends the whole grant (every token of that Google account).
      const token = form.get('token') ?? ''
      revoked.push(token)
      const email = refreshTokens.get(token)?.email ?? accessTokens.get(token)
      for (const [t, grant] of refreshTokens) if (grant.email === email) refreshTokens.delete(t)
      for (const [t, owner] of accessTokens) if (owner === email) accessTokens.delete(t)
      return json(res, 200, {})
    }

    json(res, 404, { error: { code: 404, message: 'Not Found' } })
  })
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  return Object.assign(fake, {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  })
}

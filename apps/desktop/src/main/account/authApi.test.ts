import { describe, expect, it } from 'vitest'
import { createAuthApi } from './authApi'

function answering(status: number, body: unknown, headers: Record<string, string> = {}) {
  const requests: { url: string; init: RequestInit }[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    requests.push({ url, init })
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
  }) as unknown as typeof fetch
  return { api: createAuthApi('http://api.test', fetchImpl), requests }
}

const user = { id: 'u1', email: 'a@example.com', name: 'A', emailVerified: true }

describe('signIn', () => {
  it('returns the bearer token from the response header and who signed in', async () => {
    const { api, requests } = answering(200, { token: 'raw', user }, { 'set-auth-token': 'signed.token' })
    expect(await api.signIn({ email: 'a@example.com', password: 'pw' })).toEqual({
      ok: true,
      value: { token: 'signed.token', user: { id: 'u1', email: 'a@example.com', name: 'A' } }
    })
    expect(requests[0].url).toBe('http://api.test/auth/sign-in/email')
    expect(JSON.parse(requests[0].init.body as string)).toEqual({ email: 'a@example.com', password: 'pw' })
    // A first-party client: it presents the API's own origin, which the API trusts.
    expect(new Headers(requests[0].init.headers).get('origin')).toBe('http://api.test')
  })

  it('explains failures the user can act on', async () => {
    const cases: [number, unknown, string][] = [
      [401, { code: 'INVALID_EMAIL_OR_PASSWORD' }, 'invalid_credentials'],
      [403, { code: 'EMAIL_NOT_VERIFIED' }, 'email_not_verified'],
      [429, { error: { code: 'rate_limited' } }, 'rate_limited'],
      [500, 'oops', 'unavailable']
    ]
    for (const [status, body, reason] of cases) {
      expect(await answering(status, body).api.signIn({ email: 'a@example.com', password: 'pw' }), reason).toEqual({
        ok: false,
        reason
      })
    }
  })

  it('reports an unreachable server as offline', async () => {
    const api = createAuthApi('http://api.test', (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch)
    expect(await api.signIn({ email: 'a@example.com', password: 'pw' })).toEqual({ ok: false, reason: 'offline' })
  })
})

describe('signUp and signOut', () => {
  it('reports a taken email', async () => {
    const { api } = answering(422, { code: 'USER_ALREADY_EXISTS' })
    expect(await api.signUp({ name: 'A', email: 'a@example.com', password: 'long-enough-1' })).toEqual({
      ok: false,
      reason: 'email_taken'
    })
  })

  it('ends the session with the bearer token', async () => {
    const { api, requests } = answering(200, { success: true })
    await api.signOut('tok')
    expect(requests[0].url).toBe('http://api.test/auth/sign-out')
    expect(new Headers(requests[0].init.headers).get('authorization')).toBe('Bearer tok')
  })
})

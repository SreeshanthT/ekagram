import { describe, expect, it, vi } from 'vitest'
import { createAuthClient, failureOf } from './authClient'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function client(...responses: (Response | Error)[]) {
  const fetchImpl = vi.fn(async () => {
    const next = responses.shift()
    if (next instanceof Error) throw next
    return next ?? json(200, {})
  })
  return { auth: createAuthClient('http://api.test', 'http://web.test', fetchImpl as typeof fetch), fetchImpl }
}

const sent = (fetchImpl: ReturnType<typeof client>['fetchImpl'], call = 0) => {
  const [url, init] = fetchImpl.mock.calls[call] as unknown as [string, RequestInit]
  return { url, init, body: init.body ? JSON.parse(init.body as string) : undefined }
}

describe('auth client', () => {
  it('sends the session cookie with every request', async () => {
    const { auth, fetchImpl } = client(json(200, null))
    await auth.getSession()
    expect(sent(fetchImpl).url).toBe('http://api.test/auth/get-session')
    expect(sent(fetchImpl).init.credentials).toBe('include')
  })

  it('reads the signed-in user, or none', async () => {
    const user = { id: 'u1', email: 'a@example.com', name: 'A', emailVerified: true, role: 'user' }
    const { auth } = client(json(200, { session: {}, user }), json(200, null))
    expect(await auth.getSession()).toEqual({
      ok: true,
      value: { id: 'u1', email: 'a@example.com', name: 'A', emailVerified: true }
    })
    expect(await auth.getSession()).toEqual({ ok: true, value: null })
  })

  it("sends email links back to this app's pages", async () => {
    const { auth, fetchImpl } = client()
    await auth.signUp('A', 'a@example.com', 'long-enough-pw')
    await auth.resendVerification('a@example.com')
    await auth.requestPasswordReset('a@example.com')
    expect(sent(fetchImpl, 0).body).toEqual({
      name: 'A',
      email: 'a@example.com',
      password: 'long-enough-pw',
      callbackURL: 'http://web.test/verified'
    })
    expect(sent(fetchImpl, 1).body.callbackURL).toBe('http://web.test/verified')
    expect(sent(fetchImpl, 2).body).toEqual({ email: 'a@example.com', redirectTo: 'http://web.test/reset-password' })
  })

  it('explains failures the way the desktop does', async () => {
    const { auth } = client(
      json(401, { code: 'INVALID_EMAIL_OR_PASSWORD' }),
      json(403, { code: 'EMAIL_NOT_VERIFIED' }),
      json(422, { code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL' }),
      json(429, { message: 'Too many requests' }),
      new TypeError('Failed to fetch')
    )
    expect(await auth.signIn('a@example.com', 'x')).toEqual({ ok: false, reason: 'invalid_credentials' })
    expect(await auth.signIn('a@example.com', 'x')).toEqual({ ok: false, reason: 'email_not_verified' })
    expect(await auth.signUp('A', 'a@example.com', 'x')).toEqual({ ok: false, reason: 'email_taken' })
    expect(await auth.signIn('a@example.com', 'x')).toEqual({ ok: false, reason: 'rate_limited' })
    expect(await auth.signIn('a@example.com', 'x')).toEqual({ ok: false, reason: 'offline' })
  })

  it('treats an expired reset token as invalid input, and a server error as unavailable', () => {
    expect(failureOf(400, 'INVALID_TOKEN')).toBe('invalid_input')
    expect(failureOf(500, undefined)).toBe('unavailable')
    // A proxy's HTML error page has no code.
    expect(failureOf(502, undefined)).toBe('unavailable')
  })
})

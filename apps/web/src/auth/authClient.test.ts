import { describe, expect, it, vi } from 'vitest'
import { createAuthClient } from './authClient'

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
    const reason = async (p: Promise<{ ok: boolean; reason?: string }>) => (await p).reason
    expect(await reason(auth.signIn('a@example.com', 'x'))).toBe('invalid_credentials')
    expect(await reason(auth.signIn('a@example.com', 'x'))).toBe('email_not_verified')
    expect(await reason(auth.signUp('A', 'a@example.com', 'x'))).toBe('email_taken')
    expect(await reason(auth.signIn('a@example.com', 'x'))).toBe('rate_limited')
    expect(await reason(auth.signIn('a@example.com', 'x'))).toBe('offline')
  })

  it("keeps Better Auth's code for pages that need it (an expired reset token)", async () => {
    const { auth } = client(json(400, { message: 'Invalid token', code: 'INVALID_TOKEN' }), json(502, '<html>'))
    expect(await auth.resetPassword('t', 'new-password-1')).toEqual({
      ok: false,
      reason: 'invalid_input',
      code: 'INVALID_TOKEN'
    })
    // A proxy's error page has no code.
    expect(await auth.signIn('a@example.com', 'x')).toEqual({ ok: false, reason: 'unavailable', code: undefined })
  })

  it('treats a non-JSON answer (a captive portal) as unreachable, never as signed out', async () => {
    const { auth } = client(new Response('<html>Log in to the Wi-Fi</html>', { status: 200 }))
    expect(await auth.getSession()).toEqual({ ok: false, reason: 'unavailable' })
  })
})

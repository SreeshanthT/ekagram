import { createHash } from 'crypto'
import { describe, expect, it, vi } from 'vitest'
import { googleSignIn } from './googleSignIn'

/** The browser in these tests: it "visits" the start URL and the API redirects back to the loopback. */
function browserThatReturns(params: (state: string) => Record<string, string>) {
  const visited: string[] = []
  const openExternal = vi.fn(async (startUrl: string) => {
    visited.push(startUrl)
    const start = new URL(startUrl)
    const port = start.searchParams.get('port')
    const state = start.searchParams.get('state')!
    // Like the API's finish step, a moment later.
    setTimeout(() => {
      void fetch(`http://127.0.0.1:${port}/callback?${new URLSearchParams(params(state))}`)
    }, 10)
  })
  return { openExternal, visited }
}

const exchanged = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))

const user = { id: 'u1', email: 'a@example.com', name: 'A' }

describe('googleSignIn', () => {
  it('opens the start page with a loopback port and state, then trades the code for a token', async () => {
    const browser = browserThatReturns((state) => ({ state, code: 'one-time-code-0123456789abcdef' }))
    const fetchImpl = exchanged(200, { token: 'tok', user })
    const result = await googleSignIn({ apiUrl: 'http://api.test', openExternal: browser.openExternal, fetchImpl })

    expect(result).toEqual({ ok: true, value: { token: 'tok', user } })
    const start = new URL(browser.visited[0])
    expect(start.origin + start.pathname).toBe('http://api.test/desktop-sign-in/start')
    expect(start.searchParams.get('provider')).toBe('google')
    expect(Number(start.searchParams.get('port'))).toBeGreaterThan(1023)
    expect(start.searchParams.get('state')!.length).toBeGreaterThanOrEqual(32)
    // The exchange proves it's this app: the verifier whose SHA-256 is the challenge sent at start.
    const sent = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)
    expect(sent.code).toBe('one-time-code-0123456789abcdef')
    expect(createHash('sha256').update(sent.verifier).digest('base64url')).toBe(start.searchParams.get('challenge'))
  })

  it('ignores a callback with the wrong state and keeps waiting for the real one', async () => {
    const visited: string[] = []
    const openExternal = vi.fn(async (startUrl: string) => {
      visited.push(startUrl)
      const start = new URL(startUrl)
      const base = `http://127.0.0.1:${start.searchParams.get('port')}/callback`
      const forged = await fetch(`${base}?state=forged-state-value-000&code=attacker-code-0123456789`)
      expect(forged.status).toBe(400)
      void fetch(
        `${base}?${new URLSearchParams({ state: start.searchParams.get('state')!, code: 'real-code-0123456789abcdef' })}`
      )
    })
    const fetchImpl = exchanged(200, { token: 'tok', user })
    const result = await googleSignIn({ apiUrl: 'http://api.test', openExternal, fetchImpl })
    expect(result.ok).toBe(true)
    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).code).toBe(
      'real-code-0123456789abcdef'
    )
  })

  it('reports a cancelled Google sign-in', async () => {
    const browser = browserThatReturns((state) => ({ state, error: 'cancelled' }))
    const fetchImpl = exchanged(200, {})
    expect(await googleSignIn({ apiUrl: 'http://api.test', openExternal: browser.openExternal, fetchImpl })).toEqual({
      ok: false,
      reason: 'cancelled'
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('takes a cancel made while it was still starting up', async () => {
    const controller = new AbortController()
    const openExternal = vi.fn(async () => controller.abort())
    const started = Date.now()
    expect(
      await googleSignIn({ apiUrl: 'http://api.test', openExternal, signal: controller.signal, timeoutMs: 60_000 })
    ).toEqual({ ok: false, reason: 'cancelled' })
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('stops waiting when the app cancels or the browser never comes back', async () => {
    const neverReturns = vi.fn(async () => {})
    const controller = new AbortController()
    const waiting = googleSignIn({ apiUrl: 'http://api.test', openExternal: neverReturns, signal: controller.signal })
    setTimeout(() => controller.abort(), 20)
    expect(await waiting).toEqual({ ok: false, reason: 'cancelled' })

    expect(await googleSignIn({ apiUrl: 'http://api.test', openExternal: neverReturns, timeoutMs: 30 })).toEqual({
      ok: false,
      reason: 'cancelled'
    })
  })

  it('reports an expired code and closes the listener either way', async () => {
    let port = ''
    const browser = browserThatReturns((state) => ({ state, code: 'stale-code-0123456789abcdef' }))
    const openExternal = vi.fn(async (url: string) => {
      port = new URL(url).searchParams.get('port')!
      await browser.openExternal(url)
    })
    const result = await googleSignIn({
      apiUrl: 'http://api.test',
      openExternal,
      fetchImpl: exchanged(400, { error: { code: 'bad_request' } })
    })
    expect(result).toEqual({ ok: false, reason: 'cancelled' })
    await expect(fetch(`http://127.0.0.1:${port}/callback`)).rejects.toThrow()
  })
})

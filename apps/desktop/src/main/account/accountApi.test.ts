import { describe, expect, it } from 'vitest'
import { createAccountApi } from './accountApi'

function api(status: number, body: unknown) {
  const requests: Request[] = []
  const fetchImpl = (async (request: Request) => {
    requests.push(request)
    return new Response(status === 204 ? null : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' }
    })
  }) as unknown as typeof fetch
  return { client: createAccountApi('http://api.test', 'tok', fetchImpl), requests }
}

describe('createAccountApi', () => {
  it('calls the account endpoints with the session token', async () => {
    const { client, requests } = api(200, { deletionScheduledFor: '2026-10-16T00:00:00.000Z' })
    expect(await client.requestDeletion()).toEqual({
      ok: true,
      value: { deletionScheduledFor: '2026-10-16T00:00:00.000Z' }
    })
    expect(requests[0].method).toBe('POST')
    expect(requests[0].url).toBe('http://api.test/me/deletion')
    expect(requests[0].headers.get('authorization')).toBe('Bearer tok')
  })

  it('revokes a device by id and treats 204 as success', async () => {
    const { client, requests } = api(204, null)
    expect(await client.revokeDevice('s 1')).toEqual({ ok: true, value: undefined })
    expect(requests[0].url).toBe('http://api.test/me/sessions/s%201')
  })

  it('treats signing out a device that is already gone as done, and a 401 as an expired session', async () => {
    expect(await api(404, { error: { code: 'not_found' } }).client.revokeDevice('gone')).toMatchObject({ ok: true })
    expect(await api(401, {}).client.listDevices()).toEqual({ ok: false, reason: 'session_expired' })
  })

  it('reports failures without throwing', async () => {
    expect(await api(429, {}).client.listDevices()).toEqual({ ok: false, reason: 'rate_limited' })
    expect(await api(500, {}).client.exportData()).toEqual({ ok: false, reason: 'unavailable' })
    const offline = createAccountApi('http://api.test', 'tok', (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch)
    expect(await offline.getMe()).toEqual({ ok: false, reason: 'offline' })
  })
})

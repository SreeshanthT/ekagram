import { describe, expect, it } from 'vitest'
import { createApiClient, type ApiErrorBody } from './index'

/** A fetch stand-in that records the request and answers with a fixed JSON response. */
function stubFetch(status: number, body: unknown) {
  const calls: Request[] = []
  const fetch = async (input: Request) => {
    calls.push(input)
    return new Response(status === 204 ? null : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' }
    })
  }
  return { fetch, calls }
}

describe('createApiClient', () => {
  it('sends typed requests with the bearer token and returns typed data', async () => {
    const task = { id: 't1', title: 'Write report', dueDate: '2026-01-14' }
    const stub = stubFetch(200, task)
    const api = createApiClient({ baseUrl: 'https://api.example.test', token: 'tok', fetch: stub.fetch })

    const { data, error } = await api.GET('/tasks/{id}', { params: { path: { id: 't1' } } })

    expect(error).toBeUndefined()
    expect(data?.title).toBe('Write report')
    expect(stub.calls[0].url).toBe('https://api.example.test/tasks/t1')
    expect(stub.calls[0].headers.get('authorization')).toBe('Bearer tok')
  })

  it('keeps extra headers in any form, and lets an explicit authorization header win', async () => {
    for (const headers of [{ 'x-client': 'web' }, new Headers({ 'x-client': 'web' }), [['x-client', 'web']]]) {
      const stub = stubFetch(200, {})
      const api = createApiClient({
        baseUrl: 'https://api.example.test',
        token: 'tok',
        headers: headers as HeadersInit,
        fetch: stub.fetch
      })
      await api.GET('/me')
      expect(stub.calls[0].headers.get('x-client')).toBe('web')
      expect(stub.calls[0].headers.get('authorization')).toBe('Bearer tok')
    }
    const stub = stubFetch(200, {})
    await createApiClient({
      baseUrl: 'https://api.example.test',
      token: 'tok',
      headers: { authorization: 'Bearer other' },
      fetch: stub.fetch
    }).GET('/me')
    expect(stub.calls[0].headers.get('authorization')).toBe('Bearer other')
  })

  it('surfaces the error envelope on failures', async () => {
    const envelope: ApiErrorBody = { error: { code: 'not_found', message: 'Task not found', requestId: 'r1' } }
    const stub = stubFetch(404, envelope)
    const api = createApiClient({ baseUrl: 'https://api.example.test', fetch: stub.fetch })

    const { data, error } = await api.PATCH('/tasks/{id}', { params: { path: { id: 'x' } }, body: { title: 'New' } })

    expect(data).toBeUndefined()
    expect(error).toEqual(envelope)
    expect(stub.calls[0].headers.get('authorization')).toBeNull()
  })
})

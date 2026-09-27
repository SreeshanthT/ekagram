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

import { createApiClient } from '@ekagram/api-client'
import { describe, expect, it } from 'vitest'
import { createHttpTransport, parseRetryAfter, readLiveEvents } from './transport'

function transportAnswering(status: number, body: unknown, headers: Record<string, string> = {}) {
  const requests: Request[] = []
  const fetch = async (request: Request) => {
    requests.push(request)
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
  }
  const api = createApiClient({ baseUrl: 'https://api.example.test', token: 'tok', fetch })
  return { transport: createHttpTransport(api), requests }
}

describe('createHttpTransport', () => {
  it('pushes and pulls through the typed client, with the bearer token', async () => {
    const pushed = transportAnswering(200, { results: [] })
    expect(await pushed.transport.push([])).toEqual({ ok: true, data: { results: [] } })
    expect(pushed.requests[0].url).toBe('https://api.example.test/sync/push')
    expect(pushed.requests[0].headers.get('authorization')).toBe('Bearer tok')

    const page = { changes: [], cursor: '7', hasMore: false, reset: false }
    const pulled = transportAnswering(200, page)
    expect(await pulled.transport.pull('5', 100)).toEqual({ ok: true, data: page })
    expect(pulled.requests[0].url).toBe('https://api.example.test/sync/pull?since=5&limit=100')
  })

  it('reports HTTP failures with the error body and Retry-After', async () => {
    const body = { error: { code: 'rate_limited', message: 'Too many requests' } }
    const { transport } = transportAnswering(429, body, { 'retry-after': '30' })
    expect(await transport.pull('0', 10)).toEqual({
      ok: false,
      kind: 'http',
      status: 429,
      error: body,
      retryAfterMs: 30_000
    })
  })

  it('reports an unreachable server as a network failure', async () => {
    const api = createApiClient({
      baseUrl: 'https://api.example.test',
      fetch: async () => {
        throw new TypeError('fetch failed')
      }
    })
    expect(await createHttpTransport(api).pull('0', 10)).toEqual({ ok: false, kind: 'network' })
  })
})

describe('parseRetryAfter', () => {
  it('reads seconds and HTTP dates', () => {
    expect(parseRetryAfter('120')).toBe(120_000)
    expect(parseRetryAfter('Wed, 30 Sep 2026 10:00:10 GMT', Date.parse('2026-09-30T10:00:00Z'))).toBe(10_000)
    expect(parseRetryAfter(null)).toBeUndefined()
    expect(parseRetryAfter('soon')).toBeUndefined()
  })
})

describe('readLiveEvents', () => {
  const body = (...chunks: string[]) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
        controller.close()
      }
    })

  it('reads notices, pings and a reconnect, however the chunks fall', async () => {
    const events = []
    for await (const event of readLiveEvents(
      body(
        'event: ready\ndata: {}\n\n: pi',
        'ng\n\nevent: chan',
        'ged\r\ndata: {}\r\n\r\n',
        'event: reconnect\ndata: {"inMs":2500}\n\n'
      )
    )) {
      events.push(event)
    }
    expect(events).toEqual([
      { type: 'ready' },
      { type: 'ping' },
      { type: 'changed' },
      { type: 'reconnect', inMs: 2500 }
    ])
  })

  it('keeps a CRLF split across two chunks as one line break', async () => {
    const events = []
    for await (const event of readLiveEvents(body('event: reconnect\r', '\ndata: {"inMs":2500}\r\n\r', '\n'))) {
      events.push(event)
    }
    expect(events).toEqual([{ type: 'reconnect', inMs: 2500 }])
  })

  it('comes back at once for a malformed delay, and skips events it does not know', async () => {
    const events = []
    for await (const event of readLiveEvents(body('event: news\ndata: {}\n\nevent: reconnect\ndata: nope\n\n'))) {
      events.push(event)
    }
    expect(events).toEqual([{ type: 'reconnect', inMs: 0 }])
  })
})

import { describe, expect, it, vi } from 'vitest'
import { aiHttpFailure, readServerSentEvents, runAiFeature } from './ai-stream'

const encoder = new TextEncoder()

/** A body arriving in these pieces (split anywhere, even inside an event). */
const bodyOf = (...pieces: string[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(encoder.encode(piece))
      controller.close()
    }
  })

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

const respond = (response: Response) => vi.fn<typeof fetch>(async () => response)

describe('reading Server-Sent Events', () => {
  it('reads a CRLF split between two pieces as one line ending', async () => {
    const events = []
    for await (const e of readServerSentEvents(bodyOf('event: result\r', '\ndata: {}\r\n\r\n'))) events.push(e)
    expect(events).toEqual([{ event: 'result', data: '{}' }])
  })

  it('reads events split across pieces, with either line ending', async () => {
    const events = []
    for await (const e of readServerSentEvents(
      bodyOf('event: delta\nda', 'ta: {"text":"a"}\n', '\nevent: done\r\ndata: {}\r\n\r\n')
    ))
      events.push(e)
    expect(events).toEqual([
      { event: 'delta', data: '{"text":"a"}' },
      { event: 'done', data: '{}' }
    ])
  })
})

describe('running an AI feature', () => {
  const done = { provider: 'groq', model: 'm', usage: { inputTokens: 1, outputTokens: 2 } }

  it('streams the text, then resolves with all of it, as the account', async () => {
    const fetch = respond(
      new Response(bodyOf(sse('delta', { text: 'Hel' }), sse('delta', { text: 'lo' }), sse('done', done)))
    )
    const deltas: string[] = []
    const result = await runAiFeature({
      apiUrl: 'http://api',
      token: 'tok',
      feature: 'check',
      input: {},
      onDelta: (text) => deltas.push(text),
      fetch
    })
    expect(result).toEqual({ ok: true, text: 'Hello', value: null, done })
    expect(deltas).toEqual(['Hel', 'lo'])
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('http://api/ai/check')
    expect((init?.headers as Record<string, string>).authorization).toBe('Bearer tok')
  })

  it('gives a structured feature’s answer as its value', async () => {
    const value = { subtasks: [{ title: 'Draft', pomodoros: 1 }] }
    const fetch = respond(new Response(bodyOf(sse('result', { value }), sse('done', done))))
    const result = await runAiFeature({ apiUrl: 'http://api', feature: 'breakdown', input: { title: 'x' }, fetch })
    expect(result).toMatchObject({ ok: true, value })
  })

  it('says why there’s no answer, keeping what had streamed', async () => {
    const failing = respond(
      new Response(bodyOf(sse('delta', { text: 'Part' }), sse('error', { code: 'ai_busy', message: 'Busy' })))
    )
    expect(await runAiFeature({ apiUrl: 'http://api', feature: 'check', input: {}, fetch: failing })).toEqual({
      ok: false,
      reason: 'ai_busy',
      message: 'Busy',
      partial: 'Part'
    })
    const odd = respond(new Response(bodyOf(sse('error', { code: 'something_new', message: '' }))))
    expect(await runAiFeature({ apiUrl: 'http://api', feature: 'check', input: {}, fetch: odd })).toMatchObject({
      reason: 'ai_failed'
    })
    // Ended without saying how: the connection broke.
    const cut = respond(new Response(bodyOf(sse('delta', { text: 'Pa' }))))
    expect(await runAiFeature({ apiUrl: 'http://api', feature: 'check', input: {}, fetch: cut })).toMatchObject({
      reason: 'offline',
      partial: 'Pa'
    })
  })

  it('maps a refused request', async () => {
    const refused = respond(
      new Response(JSON.stringify({ error: { code: 'limit_reached', message: 'Used up' } }), { status: 429 })
    )
    expect(await runAiFeature({ apiUrl: 'http://api', feature: 'check', input: {}, fetch: refused })).toEqual({
      ok: false,
      reason: 'limit_reached',
      message: 'Used up',
      partial: ''
    })
    expect(aiHttpFailure(401, undefined)).toBe('session_expired')
    expect(aiHttpFailure(403, 'consent_required')).toBe('consent_required')
    expect(aiHttpFailure(409, 'conflict')).toBe('consent_required')
    expect(aiHttpFailure(429, 'rate_limited')).toBe('rate_limited')
    expect(aiHttpFailure(503, 'unavailable')).toBe('ai_unavailable')
    expect(aiHttpFailure(400, 'bad_request')).toBe('invalid_input')
    expect(aiHttpFailure(500, 'internal')).toBe('unavailable')
  })

  it('is offline when it can’t connect, and cancelled when stopped', async () => {
    const down = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    expect(await runAiFeature({ apiUrl: 'http://api', feature: 'check', input: {}, fetch: down })).toMatchObject({
      reason: 'offline'
    })
    const abort = new AbortController()
    abort.abort()
    const stopped = vi.fn(async () => {
      throw new DOMException('aborted', 'AbortError')
    })
    expect(
      await runAiFeature({ apiUrl: 'http://api', feature: 'check', input: {}, fetch: stopped, signal: abort.signal })
    ).toMatchObject({ reason: 'cancelled' })
  })
})

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { anthropicProvider } from './anthropic'
import { AiProviderError, type AiDelta } from './provider'

// The Claude adapter against a stand-in for Anthropic's Messages API (its streamed event format).

type Script = { status?: number; text?: string[]; stopReason?: string }
let next: Script = {}
let lastBody: Record<string, unknown> = {}
let server: Server
let url = ''

const event = (type: string, data: Record<string, unknown>) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`

beforeAll(async () => {
  server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    lastBody = JSON.parse(raw || '{}')
    const script = next
    if (script.status) {
      res.writeHead(script.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(
      event('message_start', {
        message: {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-opus-5-5',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 31, output_tokens: 1 }
        }
      })
    )
    res.write(event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }))
    for (const text of script.text ?? []) {
      res.write(event('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }))
    }
    res.write(event('content_block_stop', { index: 0 }))
    res.write(
      event('message_delta', {
        delta: { stop_reason: script.stopReason ?? 'end_turn', stop_sequence: null },
        usage: { output_tokens: 9 }
      })
    )
    res.end(event('message_stop', {}))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

const claude = () => anthropicProvider({ apiKey: 'sk-test', model: 'claude-opus-5-5', baseURL: url })
const request = { system: 'Be brief.', messages: [{ role: 'user' as const, content: 'Hi' }], maxTokens: 100 }

async function run(jsonSchema?: Record<string, unknown>) {
  const deltas: AiDelta[] = []
  for await (const d of claude().stream({ ...request, jsonSchema }, new AbortController().signal)) deltas.push(d)
  return deltas
}

describe('the Claude adapter', () => {
  it('streams the answer, then the tokens used, with low effort', async () => {
    next = { text: ['Hello', ' there.'] }
    expect(await run()).toEqual([
      { text: 'Hello' },
      { text: ' there.' },
      { usage: { inputTokens: 31, outputTokens: 9 } }
    ])
    expect(lastBody).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 100,
      system: 'Be brief.',
      output_config: { effort: 'low' },
      stream: true
    })
  })

  it('says when the answer stopped at its token limit', async () => {
    next = { text: ['Part'], stopReason: 'max_tokens' }
    expect(await run()).toContainEqual({ cutShort: true })
  })

  it('asks for JSON in the instructions', async () => {
    next = { text: ['{}'] }
    await run({ type: 'object' })
    expect(lastBody.system).toMatch(/JSON only[\s\S]*"type":"object"/)
  })

  it('reports a refusal, a rate limit and an unreachable service as provider failures', async () => {
    next = { text: [], stopReason: 'refusal' }
    await expect(run()).rejects.toMatchObject({ kind: 'invalid' })
    next = { status: 429 }
    await expect(run()).rejects.toMatchObject({ kind: 'rate_limited', status: 429 })
    const nowhere = anthropicProvider({ apiKey: 'k', model: 'm', baseURL: 'http://127.0.0.1:1' })
    const err = await (async () => {
      for await (const d of nowhere.stream(request, new AbortController().signal)) void d
    })().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AiProviderError)
    expect((err as AiProviderError).transient).toBe(true)
  })
})

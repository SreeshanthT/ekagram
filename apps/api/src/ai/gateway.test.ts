import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { startFakeAi, type FakeAi } from '../test/fakeAi'
import { AiInvalidOutputError, AiStreamBrokeError, AiUnavailableError, createAiGateway, extractJson } from './gateway'
import { openAiCompatible, sseData } from './openaiCompatible'
import { AiProviderError, type AiProvider, type AiRequest } from './provider'

let first: FakeAi
let second: FakeAi

beforeAll(async () => {
  first = await startFakeAi()
  second = await startFakeAi()
})
afterAll(async () => {
  await first.close()
  await second.close()
})
beforeEach(() => {
  for (const f of [first, second]) {
    f.replies.length = 0
    f.requests.length = 0
  }
})

const provider = (fake: FakeAi, id = 'ollama', apiKey: string | null = null, jsonSchema = true): AiProvider =>
  openAiCompatible({ id, baseUrl: `${fake.url}/v1`, apiKey, model: 'm', jsonSchema })
const request: AiRequest = { system: 'Be brief.', messages: [{ role: 'user', content: 'Hi' }], maxTokens: 50 }
const signal = () => new AbortController().signal

async function collect(gen: AsyncGenerator<string, unknown>) {
  let text = ''
  for (;;) {
    const next = await gen.next()
    if (next.done) return { text, result: next.value }
    text += next.value
  }
}

const streamOf = (text: string) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text))
      controller.close()
    }
  })

describe('the OpenAI-compatible adapter', () => {
  it('reads Server-Sent Events, skipping comments, blank and broken lines', async () => {
    const lines: string[] = []
    for await (const data of sseData(
      streamOf(': ping\r\ndata: {"a":1}\n\ndata:\ndata: x\ndata: [DONE]\ndata: after\n')
    )) {
      lines.push(data)
    }
    expect(lines).toEqual(['{"a":1}', 'x'])
  })

  it('keeps the last line when the stream ends without a newline', async () => {
    const lines: string[] = []
    for await (const data of sseData(streamOf('data: {"a":1}\ndata: {"usage":2}'))) lines.push(data)
    expect(lines).toEqual(['{"a":1}', '{"usage":2}'])
  })

  it('streams the answer and its token counts, sending the system prompt, limits and key', async () => {
    const answer = await collect(createAiGateway([provider(first, 'groq', 'key-123')]).stream(request, signal()))
    expect(answer).toEqual({
      text: 'Hello! Ready to help.',
      result: { provider: 'groq', model: 'm', usage: { inputTokens: 42, outputTokens: 7 } }
    })
    const sent = first.requests[0]
    expect(sent.authorization).toBe('Bearer key-123')
    expect(sent.body).toMatchObject({
      model: 'm',
      stream: true,
      max_tokens: 50,
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hi' }
      ]
    })
  })

  it('asks for JSON, by schema where the provider enforces it', async () => {
    const schema = { type: 'object' }
    for (const p of [provider(first), provider(first, 'groq', 'k', false)]) {
      await collect(createAiGateway([p]).stream({ ...request, jsonSchema: schema }, signal()))
    }
    expect(first.requests[0].body.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'answer', schema }
    })
    expect(first.requests[1].body.response_format).toEqual({ type: 'json_object' })
  })

  it('says what went wrong: rate limited, down, refused, or not running', async () => {
    const kindOf = async (p: AiProvider) => {
      try {
        for await (const _ of p.stream(request, signal())) void _
      } catch (err) {
        return (err as AiProviderError).kind
      }
      return 'no failure'
    }
    first.replies.push({ status: 429 }, { status: 503 }, { status: 401 }, { status: 400 })
    expect([
      await kindOf(provider(first)),
      await kindOf(provider(first)),
      await kindOf(provider(first)),
      await kindOf(provider(first))
    ]).toEqual(['rate_limited', 'unavailable', 'refused', 'invalid'])
    const nowhere = openAiCompatible({
      id: 'ollama',
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: null,
      model: 'm',
      jsonSchema: true
    })
    expect(await kindOf(nowhere)).toBe('unavailable')
  })
})

describe('the gateway', () => {
  it('moves to the next provider at once when one is rate limited', async () => {
    first.replies.push({ status: 429 })
    const answer = await collect(
      createAiGateway([provider(first), provider(second, 'gemini')]).stream(request, signal())
    )
    expect(answer.result).toMatchObject({ provider: 'gemini' })
    expect(first.requests).toHaveLength(1)
  })

  it('tries a provider that’s down once more before the next', async () => {
    first.replies.push({ status: 503 }, { status: 503 })
    const answer = await collect(
      createAiGateway([provider(first), provider(second, 'gemini')]).stream(request, signal())
    )
    expect(first.requests).toHaveLength(2)
    expect(answer.result).toMatchObject({ provider: 'gemini' })
    first.replies.push({ status: 503 })
    expect((await collect(createAiGateway([provider(first)]).stream(request, signal()))).result).toMatchObject({
      provider: 'ollama'
    })
  })

  it('gives up when every provider is busy, saying so, and doesn’t retry a request that can’t work', async () => {
    first.replies.push({ status: 429 })
    second.replies.push({ status: 429 })
    const busy = collect(createAiGateway([provider(first), provider(second)]).stream(request, signal()))
    await expect(busy).rejects.toMatchObject({ rateLimited: true })
    await expect(busy).rejects.toBeInstanceOf(AiUnavailableError)

    first.replies.push({ status: 400 })
    await expect(
      collect(createAiGateway([provider(first), provider(second)]).stream(request, signal()))
    ).rejects.toMatchObject({
      kind: 'invalid'
    })
    expect(second.requests).toHaveLength(1)
    await expect(collect(createAiGateway([]).stream(request, signal()))).rejects.toBeInstanceOf(AiUnavailableError)
  })

  it('moves on from a provider that takes too long to start', async () => {
    first.replies.push({ hang: true }, { hang: true })
    const answer = await collect(
      createAiGateway([provider(first), provider(second, 'gemini')], {
        startTimeoutMs: 200,
        localStartTimeoutMs: 200
      }).stream(request, signal())
    )
    expect(answer.result).toMatchObject({ provider: 'gemini' })
  })

  it('lets a slow answer take as long as it needs, while it keeps coming', async () => {
    // 5 pieces 150 ms apart: longer in all than either limit, never quiet for longer than one.
    first.replies.push({ chunks: ['a', 'b', 'c', 'd', 'e'], delayMs: 150 })
    const answer = await collect(
      createAiGateway([provider(first)], { localStartTimeoutMs: 400, idleTimeoutMs: 400 }).stream(request, signal())
    )
    expect(answer.text).toBe('abcde')
  })

  it('meters an answer that broke off part-way, without moving elsewhere', async () => {
    first.replies.push({ chunks: ['Half an ans'], cutOff: true })
    const gen = createAiGateway([provider(first), provider(second, 'gemini')]).stream(request, signal())
    const err = await collect(gen).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AiStreamBrokeError)
    expect((err as AiStreamBrokeError).result).toEqual({
      provider: 'ollama',
      model: 'm',
      usage: { inputTokens: 0, outputTokens: 3 }
    })
    expect(second.requests).toHaveLength(0)
  })

  it('reports itself, and where content may go, without keys', () => {
    expect(createAiGateway([provider(first, 'groq', 'secret'), provider(second, 'gemini', 'secret')]).status()).toEqual(
      {
        available: true,
        provider: 'groq',
        model: 'm',
        fallbacks: ['gemini'],
        processors: [
          { id: 'groq', name: 'Groq', hosted: true },
          { id: 'gemini', name: 'Google Gemini', hosted: true }
        ]
      }
    )
    expect(createAiGateway([provider(first)]).status().processors).toEqual([
      { id: 'ollama', name: 'Ekagram’s own AI model (Ollama)', hosted: false }
    ])
    expect(createAiGateway([]).status()).toEqual({
      available: false,
      provider: null,
      model: null,
      fallbacks: [],
      processors: []
    })
  })
})

describe('JSON answers', () => {
  const schema = z.object({ subtasks: z.array(z.string()).min(1) })

  it('finds the JSON in prose or a code fence', () => {
    expect(extractJson('Sure! {"a": [1]} Hope that helps')).toEqual({ a: [1] })
    expect(extractJson('```json\n[1, 2]\n```')).toEqual([1, 2])
    // Up to the bracket that closes it, whatever follows; brackets inside strings don't count.
    expect(extractJson('{"a": "x}]"} (ask for more {details}!)')).toEqual({ a: 'x}]' })
    expect(extractJson('{"a": "say \\"hi\\" }"}')).toEqual({ a: 'say "hi" }' })
    expect(() => extractJson('{"a": [1, 2')).toThrow(/unfinished/)
    expect(() => extractJson('no json here')).toThrow()
  })

  it('asks again once, saying what was wrong, and adds up the tokens', async () => {
    first.replies.push(
      { chunks: ['{"subtasks": []}'], usage: { prompt_tokens: 10, completion_tokens: 5 } },
      { chunks: ['{"subtasks": ["Draft", "Send"]}'], usage: { prompt_tokens: 20, completion_tokens: 6 } }
    )
    const { value, result } = await createAiGateway([provider(first)]).completeJson(request, schema, signal())
    expect(value).toEqual({ subtasks: ['Draft', 'Send'] })
    expect(result.usage).toEqual({ inputTokens: 30, outputTokens: 11 })
    const retry = first.requests[1].body.messages as { role: string; content: string }[]
    expect(retry.at(-1)?.content).toMatch(/wasn't usable/)
    expect(retry.at(-2)).toEqual({ role: 'assistant', content: '{"subtasks": []}' })
  })

  it('fails if the second answer doesn’t fit either', async () => {
    first.replies.push({ chunks: ['nope'] }, { chunks: ['still nope'] })
    first.replies[0].usage = { prompt_tokens: 3, completion_tokens: 1 }
    first.replies[1].usage = { prompt_tokens: 4, completion_tokens: 2 }
    const failed = createAiGateway([provider(first)]).completeJson(request, schema, signal())
    await expect(failed).rejects.toBeInstanceOf(AiInvalidOutputError)
    // What both tries used is still known, to be metered.
    await expect(failed).rejects.toMatchObject({ result: { usage: { inputTokens: 7, outputTokens: 3 } } })
  })

  it('passes on that an answer stopped at its length limit', async () => {
    first.replies.push({ chunks: ['Part'], cutShort: true })
    const it = createAiGateway([provider(first)]).stream(request, signal())
    let next = await it.next()
    while (!next.done) next = await it.next()
    expect(next.value.cutShort).toBe(true)
  })

  it('still meters the first answer when asking again fails', async () => {
    first.replies.push({ chunks: ['nope'], usage: { prompt_tokens: 3, completion_tokens: 1 } }, { status: 400 })
    const failed = createAiGateway([provider(first)]).completeJson(request, schema, signal())
    await expect(failed).rejects.toBeInstanceOf(AiStreamBrokeError)
    await expect(failed).rejects.toMatchObject({
      result: { usage: { inputTokens: 3, outputTokens: 1 } },
      cause: expect.any(AiProviderError)
    })
  })
})

import { AiProviderError, errorKind, type AiDelta, type AiProvider, type AiRequest } from './provider'

// The OpenAI-compatible chat API (POST <base>/chat/completions, streamed as Server-Sent Events), which
// Ollama, Groq, Gemini, OpenRouter and Cerebras all serve. Plain fetch: one small adapter for all of
// them, rather than a vendor SDK per provider.

export interface OpenAiCompatibleOptions {
  id: string
  baseUrl: string
  apiKey: string | null
  model: string
  /** Pass the JSON Schema as `response_format` (only where the provider enforces it). */
  jsonSchema: boolean
  fetch?: typeof fetch
}

/** The `data:` payloads of an SSE stream, one at a time ("[DONE]" ends it). */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const decoder = new TextDecoder()
  let buffer = ''
  const lines = function* (final: boolean) {
    let end: number
    while ((end = buffer.indexOf('\n')) >= 0) {
      yield buffer.slice(0, end).replace(/\r$/, '')
      buffer = buffer.slice(end + 1)
    }
    // The stream ended without a final newline: its last line still counts.
    if (final && buffer) {
      yield buffer
      buffer = ''
    }
  }
  const chunks = (async function* () {
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>)
      yield decoder.decode(chunk, { stream: true })
    yield decoder.decode()
  })()
  for await (const text of chunks) {
    buffer += text
    for (const line of lines(false)) {
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') return
      if (data) yield data
    }
  }
  for (const line of lines(true)) {
    if (!line.startsWith('data:')) continue
    const data = line.slice(5).trim()
    if (data && data !== '[DONE]') yield data
  }
}

interface ChunkJson {
  choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null
  error?: { message?: string }
}

export function openAiCompatible(options: OpenAiCompatibleOptions): AiProvider {
  const doFetch = options.fetch ?? fetch
  return {
    id: options.id,
    model: options.model,
    async *stream(request: AiRequest, signal: AbortSignal): AsyncIterable<AiDelta> {
      const body: Record<string, unknown> = {
        model: options.model,
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: request.maxTokens,
        messages: [{ role: 'system', content: request.system }, ...request.messages]
      }
      if (request.jsonSchema) {
        body.response_format = options.jsonSchema
          ? { type: 'json_schema', json_schema: { name: 'answer', schema: request.jsonSchema } }
          : { type: 'json_object' }
      }
      let res: Response
      try {
        res = await doFetch(`${options.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {})
          },
          body: JSON.stringify(body),
          signal
        })
      } catch (err) {
        if (signal.aborted) throw err
        // Not running (Ollama not started) or not reachable.
        throw new AiProviderError(`${options.id} couldn't be reached`, 'unavailable')
      }
      if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => {})
        throw new AiProviderError(`${options.id} answered ${res.status}`, errorKind(res.status), res.status)
      }
      let usage: { inputTokens: number; outputTokens: number } | null = null
      const data$ = (async function* () {
        try {
          yield* sseData(res.body!)
        } catch (err) {
          if (signal.aborted) throw err
          // The connection dropped part-way.
          throw new AiProviderError(`${options.id} stopped answering`, 'unavailable')
        }
      })()
      for await (const data of data$) {
        let chunk: ChunkJson
        try {
          chunk = JSON.parse(data) as ChunkJson
        } catch {
          continue // a line that isn't JSON: skip it, as OpenAI's own clients do
        }
        if (chunk.error) throw new AiProviderError(chunk.error.message ?? `${options.id} failed`, 'unavailable')
        const text = chunk.choices?.[0]?.delta?.content
        if (text) yield { text }
        if (chunk.choices?.[0]?.finish_reason === 'length') yield { cutShort: true }
        if (chunk.usage) {
          usage = { inputTokens: chunk.usage.prompt_tokens ?? 0, outputTokens: chunk.usage.completion_tokens ?? 0 }
        }
      }
      if (usage) yield { usage }
    }
  }
}

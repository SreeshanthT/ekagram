import type { AiStatus } from '@ekagram/contract'
import { z } from 'zod'
import type { AiConfig } from '../config'
import { anthropicProvider } from './anthropic'
import { openAiCompatible } from './openaiCompatible'
import { OPENAI_COMPATIBLE_PRESETS } from './presets'
import { AiProviderError, type AiProvider, type AiRequest, type AiUsage } from './provider'

// The AI gateway (#147): the configured provider, then its fallbacks in turn when one is busy or
// unreachable. Free tiers have low limits shared by every user of the account, so a rate limit moves
// on to the next provider straight away; an outage gets one more try first. Once an answer has started
// streaming it can't move to another provider, so a failure then ends the request.

/** Longest any one answer may take. */
const REQUEST_TIMEOUT_MS = 90_000

export interface AiResult {
  provider: string
  model: string
  usage: AiUsage
}

export interface AiGateway {
  status(): AiStatus
  /** The answer as it streams; its return value says who answered and the tokens used. */
  stream(request: AiRequest, signal: AbortSignal): AsyncGenerator<string, AiResult>
  /** A JSON answer, validated; asked again once (with the problem) if it doesn't fit. */
  completeJson<T>(
    request: AiRequest,
    schema: z.ZodType<T>,
    signal: AbortSignal
  ): Promise<{ value: T; result: AiResult }>
}

/** Every provider failed (or AI is off): the request can't be answered now. */
export class AiUnavailableError extends Error {
  constructor(
    message: string,
    readonly rateLimited = false
  ) {
    super(message)
    this.name = 'AiUnavailableError'
  }
}

export function providersFrom(config: AiConfig, fetchImpl?: typeof fetch): AiProvider[] {
  return config.map((p) =>
    p.id === 'anthropic'
      ? anthropicProvider({ apiKey: p.apiKey ?? '', model: p.model, baseURL: p.baseUrl ?? undefined })
      : openAiCompatible({
          id: p.id,
          baseUrl: p.baseUrl ?? OPENAI_COMPATIBLE_PRESETS[p.id].baseUrl,
          apiKey: p.apiKey,
          model: p.model,
          jsonSchema: OPENAI_COMPATIBLE_PRESETS[p.id].jsonSchema,
          fetch: fetchImpl
        })
  )
}

/** The first JSON object or array in a model's answer (which may wrap it in prose or a code fence). */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)
  const candidate = (fenced ? fenced[1] : text).trim()
  const start = candidate.search(/[[{]/)
  if (start < 0) throw new Error('no JSON in the answer')
  const open = candidate[start]
  const end = candidate.lastIndexOf(open === '{' ? '}' : ']')
  if (end < start) throw new Error('unfinished JSON in the answer')
  return JSON.parse(candidate.slice(start, end + 1))
}

export function createAiGateway(providers: AiProvider[]): AiGateway {
  const status = (): AiStatus => ({
    available: providers.length > 0,
    provider: providers[0]?.id ?? null,
    model: providers[0]?.model ?? null,
    fallbacks: providers.slice(1).map((p) => p.id)
  })

  async function* stream(request: AiRequest, signal: AbortSignal): AsyncGenerator<string, AiResult> {
    if (providers.length === 0) throw new AiUnavailableError('AI is turned off on this server')
    const limited = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    let rateLimited = false
    for (const provider of providers) {
      for (let attempt = 0; attempt < 2; attempt++) {
        let started = false
        let usage: AiUsage = { inputTokens: 0, outputTokens: 0 }
        try {
          for await (const delta of provider.stream(request, limited)) {
            if ('text' in delta) {
              started = true
              yield delta.text
            } else usage = delta.usage
          }
          return { provider: provider.id, model: provider.model, usage }
        } catch (err) {
          if (signal.aborted) throw err
          // Started answering, or not something another try could fix: this request is over.
          if (started || !(err instanceof AiProviderError) || !err.transient) throw err
          if (err.kind === 'rate_limited') {
            rateLimited = true
            break // straight to the next provider
          }
          // Unavailable: once more on this provider, then the next.
        }
      }
    }
    throw new AiUnavailableError(
      rateLimited ? 'The AI service is busy. Try again in a minute.' : 'The AI service can’t be reached right now.',
      rateLimited
    )
  }

  async function completeJson<T>(request: AiRequest, schema: z.ZodType<T>, signal: AbortSignal) {
    const run = async (req: AiRequest) => {
      let text = ''
      const it = stream(req, signal)
      for (;;) {
        const next = await it.next()
        if (next.done) return { text, result: next.value }
        text += next.value
      }
    }
    let attempt = await run(request)
    let problem: string
    try {
      return { value: schema.parse(extractJson(attempt.text)), result: attempt.result }
    } catch (err) {
      problem = err instanceof z.ZodError ? z.prettifyError(err) : (err as Error).message
    }
    // Once more, told what was wrong; the user still previews whatever comes back.
    const first = attempt.result
    attempt = await run({
      ...request,
      messages: [
        ...request.messages,
        { role: 'assistant', content: attempt.text },
        {
          role: 'user',
          content: `That answer wasn't usable (${problem}). Reply with the JSON only, matching the format.`
        }
      ]
    })
    const usage = {
      inputTokens: first.usage.inputTokens + attempt.result.usage.inputTokens,
      outputTokens: first.usage.outputTokens + attempt.result.usage.outputTokens
    }
    return { value: schema.parse(extractJson(attempt.text)), result: { ...attempt.result, usage } }
  }

  return { status, stream, completeJson }
}

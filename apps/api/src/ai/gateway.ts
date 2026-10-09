import type { AiStatus } from '@ekagram/contract'
import { z } from 'zod'
import type { AiConfig } from '../config'
import { anthropicProvider } from './anthropic'
import { openAiCompatible } from './openaiCompatible'
import { OPENAI_COMPATIBLE_PRESETS, processorOf } from './presets'
import { AiProviderError, type AiProvider, type AiRequest, type AiUsage } from './provider'

// The AI gateway (#147): the configured provider, then its fallbacks in turn when one is busy or
// unreachable. Free tiers have low limits shared by every user of the account, so a rate limit moves
// on to the next provider straight away; an outage gets one more try first. Once an answer has started
// streaming it can't move to another provider, so a failure then ends the request.

/** How long a provider gets to start answering before it counts as down (and the next is tried). A
 *  model on this server's own machine may first have to load into memory: on a CPU that alone can take
 *  a minute or more, so it gets longer. */
const START_TIMEOUT_MS = 60_000
const LOCAL_START_TIMEOUT_MS = 180_000
/** Once it's answering, how long it may go quiet. There's no limit on the whole answer: a local model
 *  on a CPU writes a few words a second, and a long answer takes minutes. */
const IDLE_TIMEOUT_MS = 60_000
/** A pause before trying a provider that was down once more. */
const RETRY_PAUSE_MS = 500

export interface AiResult {
  provider: string
  model: string
  usage: AiUsage
  /** The answer stopped at the token limit, unfinished. */
  cutShort?: boolean
}

export interface AiGateway {
  /** What answers (everything but whether a given account consented). */
  status(): Omit<AiStatus, 'consented' | 'quota'>
  /** The answer as it streams; its return value says who answered and the tokens used. */
  stream(request: AiRequest, signal: AbortSignal): AsyncGenerator<string, AiResult>
  /** A JSON answer, validated; asked again once (with the problem) if it doesn't fit. */
  completeJson<T>(
    request: AiRequest,
    schema: z.ZodType<T>,
    signal: AbortSignal
  ): Promise<{ value: T; result: AiResult }>
}

/** A provider failed part-way through an answer: what it had used by then, so it's still metered. */
export class AiStreamBrokeError extends Error {
  constructor(
    readonly result: AiResult,
    readonly cause: unknown
  ) {
    super('The answer stopped part-way')
    this.name = 'AiStreamBrokeError'
  }
}

/** A structured answer didn't fit its format, even when asked again: what it used, so it's metered. */
export class AiInvalidOutputError extends Error {
  constructor(
    readonly result: AiResult,
    readonly problem: string
  ) {
    super(`The AI's answer didn't fit its format: ${problem}`)
    this.name = 'AiInvalidOutputError'
  }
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

/** The first JSON object or array in a model's answer (which may wrap it in prose or a code fence):
 *  up to the bracket that closes it, so text after it (braces included) doesn't matter. */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)
  const candidate = fenced ? fenced[1] : text
  const start = candidate.search(/[[{]/)
  if (start < 0) throw new Error('no JSON in the answer')
  let depth = 0
  let inString = false
  for (let i = start; i < candidate.length; i++) {
    const c = candidate[i]
    if (inString) {
      if (c === '\\') i++
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === '{' || c === '[') depth++
    else if (c === '}' || c === ']') {
      depth--
      if (depth === 0) return JSON.parse(candidate.slice(start, i + 1))
    }
  }
  throw new Error('unfinished JSON in the answer')
}

/** Roughly how many tokens some text is (for an answer cut off before the provider said). */
const estimateTokens = (text: string) => Math.ceil(text.length / 4)

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true })
  })

export function createAiGateway(
  providers: AiProvider[],
  {
    startTimeoutMs = START_TIMEOUT_MS,
    localStartTimeoutMs = LOCAL_START_TIMEOUT_MS,
    idleTimeoutMs = IDLE_TIMEOUT_MS
  }: { startTimeoutMs?: number; localStartTimeoutMs?: number; idleTimeoutMs?: number } = {}
): AiGateway {
  const status = (): Omit<AiStatus, 'consented' | 'quota'> => ({
    available: providers.length > 0,
    provider: providers[0]?.id ?? null,
    model: providers[0]?.model ?? null,
    fallbacks: providers.slice(1).map((p) => p.id),
    processors: providers.map((p) => processorOf(p.id))
  })

  async function* stream(request: AiRequest, signal: AbortSignal): AsyncGenerator<string, AiResult> {
    if (providers.length === 0) throw new AiUnavailableError('AI is turned off on this server')
    let rateLimited = false
    for (const provider of providers) {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt > 0) await pause(RETRY_PAUSE_MS, signal)
        if (signal.aborted) throw signal.reason
        // Quiet for too long (not started, or stalled part-way): taken as down.
        const timeout = new AbortController()
        let timer = setTimeout(
          () => timeout.abort(),
          processorOf(provider.id).hosted ? startTimeoutMs : localStartTimeoutMs
        )
        const heard = () => {
          clearTimeout(timer)
          timer = setTimeout(() => timeout.abort(), idleTimeoutMs)
        }
        let written = ''
        let usage: AiUsage | null = null
        let cutShort = false
        try {
          for await (const delta of provider.stream(request, AbortSignal.any([signal, timeout.signal]))) {
            heard()
            if ('text' in delta) {
              written += delta.text
              yield delta.text
            } else if ('usage' in delta) usage = delta.usage
            else cutShort = true
          }
          clearTimeout(timer)
          return {
            provider: provider.id,
            model: provider.model,
            usage: usage ?? { inputTokens: 0, outputTokens: estimateTokens(written) },
            ...(cutShort ? { cutShort } : {})
          }
        } catch (raw) {
          clearTimeout(timer)
          if (signal.aborted) throw raw
          // Taking too long counts as down: on to another try.
          const err = timeout.signal.aborted ? new AiProviderError(`${provider.id} took too long`, 'unavailable') : raw
          if (written) {
            // Part of an answer: it can't move elsewhere now, and what it used still counts.
            throw new AiStreamBrokeError(
              {
                provider: provider.id,
                model: provider.model,
                usage: usage ?? { inputTokens: 0, outputTokens: estimateTokens(written) }
              },
              err
            )
          }
          if (!(err instanceof AiProviderError) || !err.transient) throw err
          if (err.kind === 'rate_limited') {
            rateLimited = true
            break // straight to the next provider
          }
          // Down or too slow: once more on this provider, then the next.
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
    const parsed = (text: string): { ok: true; value: T } | { ok: false; problem: string } => {
      try {
        return { ok: true, value: schema.parse(extractJson(text)) }
      } catch (err) {
        return { ok: false, problem: err instanceof z.ZodError ? z.prettifyError(err) : (err as Error).message }
      }
    }
    let attempt = await run(request)
    const firstTry = parsed(attempt.text)
    if (firstTry.ok) return { value: firstTry.value, result: attempt.result }
    // Once more, told what was wrong; the user still previews whatever comes back.
    const first = attempt.result
    const withFirst = (later: AiResult): AiResult => ({
      ...later,
      usage: {
        inputTokens: first.usage.inputTokens + later.usage.inputTokens,
        outputTokens: first.usage.outputTokens + later.usage.outputTokens
      }
    })
    try {
      attempt = await run({
        ...request,
        messages: [
          ...request.messages,
          { role: 'assistant', content: attempt.text },
          {
            role: 'user',
            content: `That answer wasn't usable (${firstTry.problem}). Reply with the JSON only, matching the format.`
          }
        ]
      })
    } catch (err) {
      // The second try failing doesn't undo the first: what that used is still metered.
      if (signal.aborted) throw err
      if (err instanceof AiStreamBrokeError) throw new AiStreamBrokeError(withFirst(err.result), err.cause)
      throw new AiStreamBrokeError(first, err)
    }
    const result = withFirst(attempt.result)
    const secondTry = parsed(attempt.text)
    if (!secondTry.ok) throw new AiInvalidOutputError(result, secondTry.problem)
    return { value: secondTry.value, result }
  }

  return { status, stream, completeJson }
}

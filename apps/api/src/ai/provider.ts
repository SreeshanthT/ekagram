// One interface for every AI provider (#147, ADR 0008): the gateway, the features and their tests
// don't know whether Ollama on this machine, a hosted free tier or Claude is answering.

export interface AiMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface AiRequest {
  /** The feature's instructions (versioned in code, src/ai/prompts). */
  system: string
  messages: AiMessage[]
  maxTokens: number
  /** Ask for a JSON answer matching this JSON Schema, where the provider can enforce it. */
  jsonSchema?: Record<string, unknown>
}

export interface AiUsage {
  inputTokens: number
  outputTokens: number
}

/** `cutShort`: the answer stopped at the request's token limit, unfinished. */
export type AiDelta = { text: string } | { usage: AiUsage } | { cutShort: true }

export interface AiProvider {
  /** The preset (`ollama`, `groq`, ...) or `anthropic`. */
  id: string
  model: string
  /** Streams the answer as text pieces, ending with the tokens used (when the provider reports them). */
  stream(request: AiRequest, signal: AbortSignal): AsyncIterable<AiDelta>
}

/**
 * A provider failed. `transient` (rate limited, overloaded, unreachable): worth trying the next
 * provider or again later. Otherwise (a bad request, a refused key) it would fail the same anywhere.
 */
export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly kind: 'rate_limited' | 'unavailable' | 'refused' | 'invalid',
    readonly status?: number
  ) {
    super(message)
    this.name = 'AiProviderError'
  }
  get transient(): boolean {
    return this.kind === 'rate_limited' || this.kind === 'unavailable'
  }
}

/** A provider's HTTP status as a failure kind. */
export function errorKind(status: number): AiProviderError['kind'] {
  if (status === 429) return 'rate_limited'
  if (status >= 500 || status === 408) return 'unavailable'
  if (status === 401 || status === 403) return 'refused'
  return 'invalid'
}

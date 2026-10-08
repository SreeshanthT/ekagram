import Anthropic from '@anthropic-ai/sdk'
import { AiProviderError, errorKind, type AiDelta, type AiProvider, type AiRequest } from './provider'

// Claude through Anthropic's SDK (Messages API, streamed). Thinking is left at the model's default
// (adaptive) and effort at `low`: these are short, everyday answers, not hard reasoning.

export function anthropicProvider(options: { apiKey: string; model: string; baseURL?: string }): AiProvider {
  const client = new Anthropic({ apiKey: options.apiKey, baseURL: options.baseURL, maxRetries: 0 })
  return {
    id: 'anthropic',
    model: options.model,
    async *stream(request: AiRequest, signal: AbortSignal): AsyncIterable<AiDelta> {
      const system = request.jsonSchema
        ? `${request.system}\n\nAnswer with JSON only, matching this JSON Schema:\n${JSON.stringify(request.jsonSchema)}`
        : request.system
      try {
        const stream = client.messages.stream(
          {
            model: options.model,
            max_tokens: request.maxTokens,
            system,
            messages: request.messages,
            output_config: { effort: 'low' }
          },
          { signal }
        )
        for await (const event of stream) {
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta')
            yield { text: event.delta.text }
        }
        const message = await stream.finalMessage()
        if (message.stop_reason === 'refusal') throw new AiProviderError('Claude declined this request', 'invalid')
        if (message.stop_reason === 'max_tokens') yield { cutShort: true }
        yield { usage: { inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens } }
      } catch (err) {
        if (err instanceof AiProviderError || signal.aborted) throw err
        if (err instanceof Anthropic.APIError && typeof err.status === 'number') {
          throw new AiProviderError(`Claude answered ${err.status}`, errorKind(err.status), err.status)
        }
        throw new AiProviderError('Claude couldn’t be reached', 'unavailable')
      }
    }
  }
}

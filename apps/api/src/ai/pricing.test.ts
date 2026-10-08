import { describe, expect, it } from 'vitest'
import { costMicros } from './pricing'

describe('AI cost', () => {
  it('prices Claude by its tokens, in micro-dollars, and free tiers and Ollama at nothing', () => {
    expect(costMicros('anthropic', 'claude-opus-5-5', { inputTokens: 1000, outputTokens: 200 })).toBe(8000)
    expect(costMicros('anthropic', 'claude-haiku-4-5', { inputTokens: 1000, outputTokens: 200 })).toBe(2000)
    expect(costMicros('groq', 'llama-3.3-70b-versatile', { inputTokens: 1000, outputTokens: 200 })).toBe(0)
    expect(costMicros('ollama', 'qwen2.5:7b', { inputTokens: 1000, outputTokens: 200 })).toBe(0)
  })
})

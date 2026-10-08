// What a request costs, in micro-dollars (millionths of a dollar), for the admin's AI spend figures.
// Prices are US dollars per million tokens: [input, output]. Ollama runs on our own machine and the
// free tiers cost nothing, so anything not listed is free.
const PRICES: Record<string, [number, number]> = {
  'anthropic/claude-opus-5-5': [4, 20],
  'anthropic/claude-sonnet-5-5': [2, 10],
  'anthropic/claude-haiku-4-5': [1, 5]
}

/** Dollars per million tokens times tokens is micro-dollars exactly. */
export function costMicros(provider: string, model: string, usage: { inputTokens: number; outputTokens: number }) {
  const price = PRICES[`${provider}/${model}`]
  return price ? Math.round(usage.inputTokens * price[0] + usage.outputTokens * price[1]) : 0
}

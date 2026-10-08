// AI providers Ekagram knows (#147). All but `anthropic` speak the OpenAI-compatible chat API, so each
// is only an address, the key's environment variable and a default model. Free tiers change: check
// a provider's current limits and data use before relying on it (README → AI).

export interface Preset {
  baseUrl: string
  /** The environment variable holding the key; null for a local provider that needs none. */
  keyVariable: string | null
  /** A model that's free on this provider and handles JSON well; AI_MODEL overrides it. */
  model: string
  /** Whether the provider enforces a JSON Schema on the answer (`response_format`). */
  jsonSchema: boolean
}

export const OPENAI_COMPATIBLE_PRESETS = {
  /** Ollama on this machine (https://ollama.com): free, private, no key. */
  ollama: { baseUrl: 'http://localhost:11434/v1', keyVariable: null, model: 'qwen2.5:7b', jsonSchema: true },
  groq: {
    baseUrl: 'https://api.groq.com/openai/v1',
    keyVariable: 'GROQ_API_KEY',
    model: 'llama-3.3-70b-versatile',
    jsonSchema: false
  },
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyVariable: 'GEMINI_API_KEY',
    model: 'gemini-2.5-flash',
    jsonSchema: true
  },
  openrouter: {
    baseUrl: 'https://openrouter.ai/api/v1',
    keyVariable: 'OPENROUTER_API_KEY',
    model: 'meta-llama/llama-3.3-70b-instruct:free',
    jsonSchema: false
  },
  cerebras: {
    baseUrl: 'https://api.cerebras.ai/v1',
    keyVariable: 'CEREBRAS_API_KEY',
    model: 'llama-3.3-70b',
    jsonSchema: false
  }
} as const satisfies Record<string, Preset>

export type OpenAiCompatibleId = keyof typeof OPENAI_COMPATIBLE_PRESETS

/** Claude, through Anthropic's own SDK. */
export const ANTHROPIC = { keyVariable: 'ANTHROPIC_API_KEY', model: 'claude-opus-5-5' } as const

export const PROVIDER_IDS = [...(Object.keys(OPENAI_COMPATIBLE_PRESETS) as OpenAiCompatibleId[]), 'anthropic'] as const
export type ProviderId = (typeof PROVIDER_IDS)[number]

export const isProviderId = (value: string): value is ProviderId => (PROVIDER_IDS as readonly string[]).includes(value)

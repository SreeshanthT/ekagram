// AI providers Ekagram knows (#147). All but `anthropic` speak the OpenAI-compatible chat API, so each
// is only an address, the key's environment variable and a default model. Free tiers change: check
// a provider's current limits and data use before relying on it (README → AI).

export interface Preset {
  /** As the consent names it. */
  name: string
  /** A third party's service (content leaves Ekagram), rather than a model Ekagram runs. */
  hosted: boolean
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
  ollama: {
    name: 'Ekagram’s own AI model (Ollama)',
    hosted: false,
    baseUrl: 'http://localhost:11434/v1',
    keyVariable: null,
    model: 'qwen2.5:7b',
    jsonSchema: true
  },
  groq: {
    name: 'Groq',
    hosted: true,
    baseUrl: 'https://api.groq.com/openai/v1',
    keyVariable: 'GROQ_API_KEY',
    model: 'llama-3.3-70b-versatile',
    jsonSchema: false
  },
  gemini: {
    name: 'Google Gemini',
    hosted: true,
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyVariable: 'GEMINI_API_KEY',
    model: 'gemini-2.5-flash',
    jsonSchema: true
  },
  openrouter: {
    name: 'OpenRouter',
    hosted: true,
    baseUrl: 'https://openrouter.ai/api/v1',
    keyVariable: 'OPENROUTER_API_KEY',
    model: 'meta-llama/llama-3.3-70b-instruct:free',
    jsonSchema: false
  },
  cerebras: {
    name: 'Cerebras',
    hosted: true,
    baseUrl: 'https://api.cerebras.ai/v1',
    keyVariable: 'CEREBRAS_API_KEY',
    model: 'llama-3.3-70b',
    jsonSchema: false
  }
} as const satisfies Record<string, Preset>

export type OpenAiCompatibleId = keyof typeof OPENAI_COMPATIBLE_PRESETS

/** Claude, through Anthropic's own SDK. */
export const ANTHROPIC = {
  name: 'Anthropic (Claude)',
  hosted: true,
  keyVariable: 'ANTHROPIC_API_KEY',
  model: 'claude-opus-5-5'
} as const

/** How the consent names a provider, and whether content leaves Ekagram. */
export function processorOf(id: string): { id: string; name: string; hosted: boolean } {
  const preset = id === 'anthropic' ? ANTHROPIC : OPENAI_COMPATIBLE_PRESETS[id as OpenAiCompatibleId]
  return preset ? { id, name: preset.name, hosted: preset.hosted } : { id, name: id, hosted: true }
}

export const PROVIDER_IDS = [...(Object.keys(OPENAI_COMPATIBLE_PRESETS) as OpenAiCompatibleId[]), 'anthropic'] as const
export type ProviderId = (typeof PROVIDER_IDS)[number]

export const isProviderId = (value: string): value is ProviderId => (PROVIDER_IDS as readonly string[]).includes(value)

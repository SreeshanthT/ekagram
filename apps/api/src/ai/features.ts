import { z } from 'zod'
import type { AiRequest } from './provider'

// The AI features the API answers (POST /ai/:feature), each a prompt template versioned in code
// (ADR 0008). #148-#150 add task breakdown, notes and "Ask doubts" here; `check` answers a fixed
// question, so an app (or a person setting up Ollama) can see that AI works end to end.

export interface AiFeature<Input = unknown> {
  id: string
  input: z.ZodType<Input>
  build(input: Input): AiRequest
}

export const defineFeature = <Input>(feature: AiFeature<Input>): AiFeature => feature as AiFeature

export const AI_FEATURES: AiFeature[] = [
  defineFeature({
    id: 'check',
    input: z.object({}).strict(),
    build: () => ({
      system: 'You are the assistant inside Ekagram, a focus and task app. Answer in one short, friendly sentence.',
      messages: [{ role: 'user', content: 'Say hello and confirm you are ready to help.' }],
      maxTokens: 100
    })
  })
]

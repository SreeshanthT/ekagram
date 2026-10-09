import { z } from 'zod'
import { breakdown } from './prompts/breakdown'
import { noteFeatures } from './prompts/notes'
import { ask } from './prompts/ask'
import { assistant } from './prompts/assistant'
import type { AiChatSubject } from '@ekagram/contract'
import type { AiMessage, AiRequest } from './provider'
import { SAFETY_PREAMBLE } from './untrusted'

// The AI features the API answers (POST /ai/:feature), each a prompt template versioned in code
// (ADR 0008): task breakdown (#148), notes (#149), "Ask doubts" (#150), the assistant (#229); `check` answers a fixed
// question, so an app (or a person setting up Ollama) can see that AI works end to end.

export interface AiFeature<Input = unknown> {
  id: string
  input: z.ZodType<Input>
  /** The request; for a conversation, with the recent part of it (`history`, oldest first). */
  build(input: Input, history?: AiMessage[]): AiRequest
  /** A conversation (#150): the task or note it's about and the question asked. The route reads the
   *  conversation before building the request, and records the question and answer once it's done. */
  chat?(input: Input): { subject: AiChatSubject; question: string; regenerate?: boolean }
  /** A structured conversation's answer as it's kept (and sent back with later messages): readable
   *  text rather than the JSON. Without it, the JSON is kept. */
  chatTranscript?(value: unknown): string
  /** A structured feature: the answer is JSON in this shape, validated (asked again once if it isn't)
   *  and sent whole as a `result` event. Without it the answer streams as text. */
  output?: z.ZodType
  /** A valid input carrying `text` wherever user content goes: the prompt-injection suite
   *  (untrusted.test.ts) runs every feature with hostile text through it. */
  sample(text: string): Input
}

export const defineFeature = <Input>(feature: AiFeature<Input>): AiFeature => feature as AiFeature

export const AI_FEATURES: AiFeature[] = [
  defineFeature({
    id: 'check',
    input: z.object({}).strict(),
    build: () => ({
      system: `${SAFETY_PREAMBLE} Answer in one short, friendly sentence.`,
      messages: [{ role: 'user', content: 'Say hello and confirm you are ready to help.' }],
      maxTokens: 100
    }),
    sample: () => ({})
  }),
  breakdown,
  ...noteFeatures,
  ask,
  assistant
]

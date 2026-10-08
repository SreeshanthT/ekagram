import { z } from 'zod'

// The AI gateway (#147, ADR 0008): every AI request goes through the API, which picks the provider
// (Ollama locally, a hosted one in production) so clients never hold a key or know which model ran.

/** Whether AI can be used, and with what (never any key). */
export const aiStatusSchema = z.object({
  available: z.boolean(),
  /** The provider and model answering, e.g. `ollama` / `qwen2.5:7b`; null when AI is off. */
  provider: z.string().nullable(),
  model: z.string().nullable(),
  /** Providers tried in turn when the first is busy. */
  fallbacks: z.array(z.string())
})
export type AiStatus = z.infer<typeof aiStatusSchema>

/** What an AI response streams, as Server-Sent Events (`event: <type>`, `data: <json>`):
 *  - `delta`: `{ text }`, more of the answer
 *  - `done`: `{ provider, model, usage: { inputTokens, outputTokens } }`, the end
 *  - `error`: `{ code, message }`, the end, without an answer */
export const aiDeltaEventSchema = z.object({ text: z.string() })
export const aiDoneEventSchema = z.object({
  provider: z.string(),
  model: z.string(),
  usage: z.object({ inputTokens: z.number().int().min(0), outputTokens: z.number().int().min(0) })
})
export const aiErrorEventSchema = z.object({ code: z.string(), message: z.string() })
export type AiDoneEvent = z.infer<typeof aiDoneEventSchema>

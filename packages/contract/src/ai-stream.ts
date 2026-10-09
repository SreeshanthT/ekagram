import type { AiDoneEvent } from './ai'

// Calling an AI feature (POST /ai/:feature) and reading its Server-Sent Events, for every client (the
// desktop main process, web). Exposed as `@ekagram/contract/ai-stream`: no zod, so UI bundles can use
// it. Keep this module free of runtime imports.

/** Why an AI request gave no (whole) answer, for the UI to explain. */
export type AiFailure =
  /** The request was stopped (the person pressed Stop, or left). */
  | 'cancelled'
  | 'offline'
  /** Signed out, or the session expired: sign in again. */
  | 'session_expired'
  /** The account hasn't agreed to how AI uses its content (or the services changed since). */
  | 'consent_required'
  /** This month's AI requests on the plan are used up. */
  | 'limit_reached'
  /** Too many requests at once: try again shortly. */
  | 'rate_limited'
  /** Every AI service is busy (free tiers share their limits). */
  | 'ai_busy'
  /** AI is off on this server, or no AI service can be reached. */
  | 'ai_unavailable'
  /** The AI's answer couldn't be used, even after asking again. */
  | 'ai_invalid_output'
  /** The conversation moved on elsewhere (a regenerate no longer matches): read it again. */
  | 'ai_chat_changed'
  | 'ai_failed'
  | 'invalid_input'
  | 'unavailable'

export type AiRunResult =
  | { ok: true; text: string; value: unknown; done: AiDoneEvent }
  /** `partial`: what had streamed before it stopped (text features). */
  | { ok: false; reason: AiFailure; message?: string; partial: string }

export interface AiRunRequest {
  /** The API's base URL. */
  apiUrl: string
  feature: string
  input: unknown
  /** How this client authenticates: a bearer token (desktop) or the session cookie (web). */
  token?: string
  credentials?: 'include' | 'same-origin' | 'omit'
  signal?: AbortSignal
  onDelta?: (text: string) => void
  fetch?: typeof fetch
}

/** Server-Sent Events from a response body: each `{ event, data }`. */
export async function* readServerSentEvents(
  body: ReadableStream<Uint8Array>
): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
      // A CR at the end may be half of a CRLF still to come: it waits for the next read.
      const held = !done && buffer.endsWith('\r')
      if (held) buffer = buffer.slice(0, -1)
      buffer = buffer.replace(/\r\n?/g, '\n') + (held ? '\r' : '')
      let end: number
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        let event = 'message'
        const data: string[] = []
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
        }
        if (data.length > 0) yield { event, data: data.join('\n') }
      }
      if (done) return
    }
  } finally {
    reader.releaseLock()
  }
}

/** What a refused request (an HTTP error before any answer) means. */
export function aiHttpFailure(status: number, code: string | undefined): AiFailure {
  if (status === 401) return 'session_expired'
  if (code === 'consent_required' || code === 'conflict') return 'consent_required'
  if (code === 'limit_reached') return 'limit_reached'
  if (status === 429) return 'rate_limited'
  if (status === 503) return 'ai_unavailable'
  if (status === 400 || status === 422) return 'invalid_input'
  return 'unavailable'
}

const AI_ERROR_CODES = new Set<string>([
  'ai_busy',
  'ai_unavailable',
  'ai_invalid_output',
  'ai_chat_changed',
  'ai_failed'
])

/** Runs an AI feature: text streams to `onDelta`; resolves with the whole answer, or why there's none. */
export async function runAiFeature(request: AiRunRequest): Promise<AiRunResult> {
  const { signal } = request
  let text = ''
  let value: unknown = null
  const failed = (reason: AiFailure, message?: string): AiRunResult => ({ ok: false, reason, message, partial: text })
  try {
    const response = await (request.fetch ?? fetch)(`${request.apiUrl}/ai/${encodeURIComponent(request.feature)}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        ...(request.token ? { authorization: `Bearer ${request.token}` } : {})
      },
      credentials: request.credentials,
      body: JSON.stringify(request.input ?? {}),
      signal
    })
    if (!response.ok || !response.body) {
      const body = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null
      return failed(aiHttpFailure(response.status, body?.error?.code), body?.error?.message)
    }
    for await (const { event, data } of readServerSentEvents(response.body)) {
      const parsed = JSON.parse(data) as Record<string, unknown>
      if (event === 'delta' && typeof parsed.text === 'string') {
        text += parsed.text
        request.onDelta?.(parsed.text)
      } else if (event === 'result') {
        value = parsed.value ?? null
      } else if (event === 'done') {
        return { ok: true, text, value, done: parsed as unknown as AiDoneEvent }
      } else if (event === 'error') {
        const code = String(parsed.code)
        return failed(AI_ERROR_CODES.has(code) ? (code as AiFailure) : 'ai_failed', String(parsed.message ?? ''))
      }
    }
    // The stream ended without saying how: the connection broke.
    return failed(signal?.aborted ? 'cancelled' : 'offline')
  } catch {
    return failed(signal?.aborted ? 'cancelled' : 'offline')
  }
}

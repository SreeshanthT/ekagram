import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'

// A stand-in AI provider (#147) speaking the OpenAI-compatible chat API that Ollama, Groq, Gemini,
// OpenRouter and Cerebras serve, so tests run the real adapter. Point a provider at `${url}/v1`.
// Each request takes the next scripted reply (or the default one).

export interface FakeAiReply {
  /** The answer, in the pieces it streams as. */
  chunks?: string[]
  /** Answer with this HTTP status instead (429 rate limited, 503 down, ...). */
  status?: number
  usage?: { prompt_tokens: number; completion_tokens: number }
  /** Wait this long between pieces (to test a client going away mid-answer). */
  delayMs?: number
  /** Say the answer stopped at the token limit. */
  cutShort?: boolean
  /** Drop the connection after the pieces, without finishing the answer. */
  cutOff?: boolean
  /** Never answer (to test timeouts). */
  hang?: boolean
}

export interface FakeAi {
  url: string
  /** Replies for the next requests, in order. */
  replies: FakeAiReply[]
  /** Requests received: their bodies and authorization headers. */
  requests: { body: Record<string, unknown>; authorization: string | undefined }[]
  close(): Promise<void>
}

const DEFAULT_REPLY: FakeAiReply = {
  chunks: ['Hello! ', 'Ready to help.'],
  usage: { prompt_tokens: 42, completion_tokens: 7 }
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let body = ''
  for await (const chunk of req) body += chunk
  return body ? (JSON.parse(body) as Record<string, unknown>) : {}
}

export async function startFakeAi(): Promise<FakeAi> {
  const fake: Omit<FakeAi, 'url' | 'close'> = { replies: [], requests: [] }
  const server = createServer(async (req, res): Promise<void> => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404).end()
      return
    }
    fake.requests.push({ body: await readJson(req), authorization: req.headers.authorization })
    const reply = fake.replies.shift() ?? DEFAULT_REPLY
    if (reply.hang) return
    if (reply.status) {
      res.writeHead(reply.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: `status ${reply.status}` } }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const text of reply.chunks ?? []) {
      if (res.destroyed) return
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`)
      if (reply.delayMs) await new Promise((resolve) => setTimeout(resolve, reply.delayMs))
    }
    if (reply.cutOff) {
      // Once what was written has gone out.
      await new Promise((resolve) => setTimeout(resolve, 50))
      res.socket?.destroy()
      return
    }
    if (reply.cutShort) res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}\n\n`)
    if (reply.usage) res.write(`data: ${JSON.stringify({ choices: [], usage: reply.usage })}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return Object.assign(fake, {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  })
}

import {
  AI_CONSENT_VERSION,
  aiChatSchema,
  aiChatSubjectSchema,
  aiConsentProvidersSchema,
  aiStatusSchema
} from '@ekagram/contract'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { currentUser } from '../auth/plugin'
import type { Db } from '../db/client'
import type { EntitlementService } from '../entitlements/service'
import { AppError, notFound } from '../errors'
import type { AiFeature } from './features'
import { AiInvalidOutputError, AiStreamBrokeError, AiUnavailableError, type AiGateway, type AiResult } from './gateway'
import { AiProviderError, type AiMessage } from './provider'
import { AI_BURST, createBurstLimiter, type BurstLimit } from './abuse'
import { giveAiConsent, hasAiConsent, withdrawAiConsent } from './consent'
import { aiQuota, finishAiRequest, reserveAiRequest } from './usage'
import {
  AiChatChangedError,
  clearAllChats,
  clearChat,
  readChat,
  readRecentChat,
  recentHistory,
  saveExchange
} from './chat'

// AI for signed-in apps (#147, ADR 0008). An answer streams back as Server-Sent Events: `delta` events
// with text (or, for a structured feature, one validated `result`), then `done` (who answered, tokens
// used) or `error`. Keys and prompts never leave the API.

export const aiRoutes: FastifyPluginAsyncZod<{
  db: Db
  entitlements: EntitlementService
  gateway: AiGateway
  features: AiFeature[]
  burst?: BurstLimit
  /** The remote kill switch (#159): false makes AI unavailable for everyone, as if it were off here. */
  isEnabled?: () => Promise<boolean>
}> = async (app, { db, entitlements, gateway, features, burst = AI_BURST, isEnabled = async () => true }) => {
  /** The gateway's status, with the kill switch applied. */
  const serving = async () => {
    const status = gateway.status()
    return (await isEnabled()) ? status : { ...status, available: false }
  }
  const byId = new Map(features.map((f) => [f.id, f]))
  const allowBurst = createBurstLimiter(burst)

  app.get(
    '/ai/status',
    { onRequest: app.requireUser, schema: { tags: ['ai'], response: { 200: aiStatusSchema } } },
    async (request) => {
      const status = await serving()
      const userId = currentUser(request).id
      const [consented, quota] = await Promise.all([
        hasAiConsent(db, userId, status.processors),
        aiQuota(db, entitlements, userId, new Date())
      ])
      return { ...status, consented, quota }
    }
  )

  // Consent (#151): the app shows what's sent and where (the status' processors), and the person agrees
  // to that version of it. Withdrawing stops AI for the account until it agrees again.
  app.post(
    '/ai/consent',
    {
      onRequest: app.requireUser,
      schema: {
        tags: ['ai'],
        body: z.object({
          version: z.literal(AI_CONSENT_VERSION),
          providers: aiConsentProvidersSchema
        }),
        response: { 204: z.null() }
      }
    },
    async (request, reply) => {
      const status = await serving()
      if (!status.available) throw new AppError(503, 'unavailable', 'AI is turned off on this server')
      // Only for what was shown: if the services changed since, the person must see the new ones first.
      if (request.body.providers.join(',') !== status.processors.map((p) => p.id).join(',')) {
        throw new AppError(409, 'conflict', 'Where AI content goes has changed. Look at the new list and agree again.')
      }
      await giveAiConsent(db, currentUser(request).id, status.processors, new Date())
      return reply.status(204).send(null)
    }
  )

  app.delete(
    '/ai/consent',
    { onRequest: app.requireUser, schema: { tags: ['ai'], response: { 204: z.null() } } },
    async (request, reply) => {
      await withdrawAiConsent(db, currentUser(request).id)
      return reply.status(204).send(null)
    }
  )

  // "Ask doubts" conversations (#150): read on any device, cleared for good.
  const chatParams = aiChatSubjectSchema
  app.get(
    '/ai/chats/:kind/:id',
    { onRequest: app.requireUser, schema: { tags: ['ai'], params: chatParams, response: { 200: aiChatSchema } } },
    async (request) => ({ messages: await readChat(db, currentUser(request).id, request.params) })
  )

  app.delete(
    '/ai/chats/:kind/:id',
    { onRequest: app.requireUser, schema: { tags: ['ai'], params: chatParams, response: { 204: z.null() } } },
    async (request, reply) => {
      await clearChat(db, currentUser(request).id, request.params)
      return reply.status(204).send(null)
    }
  )

  // Every conversation at once: also those about tasks and notes since deleted.
  app.delete(
    '/ai/chats',
    { onRequest: app.requireUser, schema: { tags: ['ai'], response: { 204: z.null() } } },
    async (request, reply) => {
      await clearAllChats(db, currentUser(request).id)
      return reply.status(204).send(null)
    }
  )

  app.post(
    '/ai/:feature',
    {
      onRequest: app.requireUser,
      schema: {
        tags: ['ai'],
        params: z.object({ feature: z.string().max(60) }),
        body: z.record(z.string(), z.unknown()).optional()
      }
    },
    async (request, reply) => {
      const feature = byId.get(request.params.feature)
      if (!feature) throw notFound('No such AI feature')
      const input = feature.input.safeParse(request.body ?? {})
      if (!input.success)
        throw new AppError(400, 'bad_request', 'This request doesn’t fit the AI feature', input.error.issues)
      const servingNow = await serving()
      if (!servingNow.available) throw new AppError(503, 'unavailable', 'AI is turned off on this server')
      const caller = currentUser(request).id
      const allowed = allowBurst(caller)
      if (!allowed.ok) {
        const seconds = Math.ceil(allowed.retryAfterMs / 1000)
        reply.header('retry-after', String(seconds))
        throw new AppError(429, 'rate_limited', `Too many AI requests at once. Try again in ${seconds}s.`)
      }
      if (!(await hasAiConsent(db, caller, servingNow.processors))) {
        throw new AppError(403, 'consent_required', 'Agree to how AI uses your content first')
      }

      // The client going away stops the provider too (no tokens spent on an answer nobody reads) -
      // watched from the start, so leaving while the quota is checked counts too.
      const abort = new AbortController()
      reply.raw.on('close', () => {
        if (!reply.raw.writableFinished) abort.abort()
      })
      const userId = currentUser(request).id
      const chat = feature.chat?.(input.data)
      const startedAt = new Date()
      const usageId = await reserveAiRequest(db, entitlements, userId, feature.id, startedAt)
      if (abort.signal.aborted) {
        await finishAiRequest(db, usageId, { status: 'cancelled', latencyMs: Date.now() - startedAt.getTime() })
        return reply
      }
      reply.hijack()
      reply.raw.writeHead(200, {
        ...(reply.getHeaders() as Record<string, string>),
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        'x-accel-buffering': 'no'
      })
      const send = (event: string, data: unknown) => {
        if (!reply.raw.writableEnded) reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      }

      let failure: { code: string; message: string } | undefined
      let result: AiResult | undefined
      let status: 'ok' | 'partial' | 'error' | 'cancelled' = 'ok'
      try {
        // A conversation: what was said lately goes with the question.
        let history: AiMessage[] | undefined
        let replacing: string[] = []
        if (chat) {
          const recent = await readRecentChat(db, userId, chat.subject)
          const [question, answer] = recent.slice(-2)
          if (chat.regenerate) {
            // Only the exchange this app showed last: if the conversation moved on (another device), the
            // app reads it again rather than the two disagreeing.
            if (question?.role !== 'user' || answer?.role !== 'assistant' || question.content !== chat.question) {
              throw new AiChatChangedError()
            }
            replacing = [question.id, answer.id]
            recent.splice(-2)
          }
          history = recentHistory(recent)
        }
        const built = feature.build(input.data, history)
        let answered = ''
        if (feature.output) {
          // Structured: validated whole, then sent in one piece.
          const answer = await gateway.completeJson(built, feature.output, abort.signal)
          result = answer.result
          answered = feature.chatTranscript?.(answer.value) ?? JSON.stringify(answer.value)
          send('result', { value: answer.value })
        } else {
          const answer = gateway.stream(built, abort.signal)
          for (;;) {
            const next = await answer.next()
            if (next.done) {
              result = next.value
              break
            }
            answered += next.value
            send('delta', { text: next.value })
          }
        }
        // Kept before the end is sent, so the conversation read next (on any device) has it - and only
        // for an app still waiting: one that stopped puts the question back to ask again.
        if (chat && answered.trim()) {
          if (abort.signal.aborted) throw abort.signal.reason
          const answer = result
          await saveExchange(db, userId, chat.subject, chat.question, answered, startedAt, replacing).catch((err) => {
            // Answered but not kept: a failure for the app, which keeps the question to ask again.
            throw new AiStreamBrokeError(answer, err)
          })
        }
        send('done', {
          provider: result.provider,
          model: result.model,
          usage: result.usage,
          ...(result.cutShort ? { cutShort: true } : {})
        })
      } catch (caught) {
        let err = caught
        if (err instanceof AiStreamBrokeError) {
          result = err.result
          err = err.cause
        }
        // It answered, unusably: like an answer cut short, it counts (tokens were spent, and a request
        // made to fail on purpose mustn't be free).
        if (err instanceof AiInvalidOutputError) result = err.result
        const invalid = err instanceof AiInvalidOutputError
        if (abort.signal.aborted) {
          status = 'cancelled'
        } else {
          status = result ? 'partial' : 'error'
          const busy = err instanceof AiUnavailableError && err.rateLimited
          const changed = err instanceof AiChatChangedError
          if (!(err instanceof AiUnavailableError || err instanceof AiProviderError || invalid || changed)) {
            request.log.error({ err }, 'An AI request failed')
          } else {
            request.log.warn({ err: { message: (err as Error).message } }, 'An AI request failed')
          }
          failure = {
            code: changed
              ? 'ai_chat_changed'
              : busy
                ? 'ai_busy'
                : err instanceof AiUnavailableError
                  ? 'ai_unavailable'
                  : invalid
                    ? 'ai_invalid_output'
                    : 'ai_failed',
            message:
              changed || err instanceof AiUnavailableError
                ? (err as Error).message
                : invalid
                  ? 'The AI’s answer couldn’t be used. Try again.'
                  : 'The AI couldn’t answer this time. Try again.'
          }
        }
      } finally {
        // Recorded before the stream ends (and before an error is sent), so the app reading its usage
        // next sees the outcome.
        await finishAiRequest(db, usageId, { status, result, latencyMs: Date.now() - startedAt.getTime() }).catch(
          (err) => request.log.error({ err }, 'Failed to record AI usage')
        )
        if (failure) send('error', failure)
        reply.raw.end()
      }
    }
  )
}

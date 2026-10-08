import { aiStatusSchema } from '@ekagram/contract'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { currentUser } from '../auth/plugin'
import type { Db } from '../db/client'
import type { EntitlementService } from '../entitlements/service'
import { AppError, notFound } from '../errors'
import type { AiFeature } from './features'
import { AiStreamBrokeError, AiUnavailableError, type AiGateway, type AiResult } from './gateway'
import { AiProviderError } from './provider'
import { finishAiRequest, reserveAiRequest } from './usage'

// AI for signed-in apps (#147, ADR 0008). An answer streams back as Server-Sent Events: `delta` events
// with text, then `done` (who answered, tokens used) or `error`. Keys and prompts never leave the API.

export const aiRoutes: FastifyPluginAsyncZod<{
  db: Db
  entitlements: EntitlementService
  gateway: AiGateway
  features: AiFeature[]
}> = async (app, { db, entitlements, gateway, features }) => {
  const byId = new Map(features.map((f) => [f.id, f]))

  app.get(
    '/ai/status',
    { onRequest: app.requireUser, schema: { tags: ['ai'], response: { 200: aiStatusSchema } } },
    async () => gateway.status()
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
      if (!gateway.status().available) throw new AppError(503, 'unavailable', 'AI is turned off on this server')

      // The client going away stops the provider too (no tokens spent on an answer nobody reads) -
      // watched from the start, so leaving while the quota is checked counts too.
      const abort = new AbortController()
      reply.raw.on('close', () => {
        if (!reply.raw.writableFinished) abort.abort()
      })
      const userId = currentUser(request).id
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

      let result: AiResult | undefined
      let status: 'ok' | 'partial' | 'error' | 'cancelled' = 'ok'
      try {
        const answer = gateway.stream(feature.build(input.data), abort.signal)
        for (;;) {
          const next = await answer.next()
          if (next.done) {
            result = next.value
            break
          }
          send('delta', { text: next.value })
        }
        send('done', { provider: result.provider, model: result.model, usage: result.usage })
      } catch (caught) {
        let err = caught
        if (err instanceof AiStreamBrokeError) {
          result = err.result
          err = err.cause
        }
        if (abort.signal.aborted) {
          status = 'cancelled'
        } else {
          status = result ? 'partial' : 'error'
          const busy = err instanceof AiUnavailableError && err.rateLimited
          if (!(err instanceof AiUnavailableError || err instanceof AiProviderError)) {
            request.log.error({ err }, 'An AI request failed')
          } else {
            request.log.warn({ err: { message: err.message } }, 'An AI request failed')
          }
          send('error', {
            code: busy ? 'ai_busy' : err instanceof AiUnavailableError ? 'ai_unavailable' : 'ai_failed',
            message: err instanceof AiUnavailableError ? err.message : 'The AI couldn’t answer this time. Try again.'
          })
        }
      } finally {
        // Recorded before the stream ends, so the app reading its usage next sees the outcome.
        await finishAiRequest(db, usageId, { status, result, latencyMs: Date.now() - startedAt.getTime() }).catch(
          (err) => request.log.error({ err }, 'Failed to record AI usage')
        )
        reply.raw.end()
      }
    }
  )
}

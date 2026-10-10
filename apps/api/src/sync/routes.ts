import {
  SYNC_PUSH_MAX_BYTES,
  syncPullQuerySchema,
  syncPullResultSchema,
  syncPushBodySchema,
  syncPushResultSchema
} from '@ekagram/contract'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { currentUser } from '../auth/plugin'
import type { Db } from '../db/client'
import { LIVE_DEFAULTS, openLiveStream, type LiveStreamOptions, type SyncHub } from './live'
import { pullChanges } from './pull'
import type { EntitlementService } from '../entitlements/service'
import { pushMutations, type SyncEntitlements } from './push'

export interface SyncRoutesOptions {
  db: Db
  entitlements?: SyncEntitlements
  /** The synced-devices limit (#119): a session over it gets 403 device_limit. It limits devices that
   *  keep an offline copy, which is what sync is for; online use through the REST routes (the web app)
   *  isn't a synced device and isn't counted. */
  devices?: Pick<EntitlementService, 'checkDevice'>
  /** Real-time sync (#245): with a hub, GET /sync/events streams "changed" notices. Without one
   *  (SYNC_LIVE=false), the route isn't there and devices keep polling. */
  live?: { hub: SyncHub; options?: LiveStreamOptions }
}

/** The sync protocol (ADR 0004): POST /sync/push and GET /sync/pull. */
export const syncRoutes: FastifyPluginAsyncZod<SyncRoutesOptions> = async (
  app,
  { db, entitlements, devices, live }
) => {
  // onRequest, not preHandler: reject anonymous requests before their body is parsed or validated.
  app.addHook('onRequest', app.requireUser)
  // Before the body is parsed too. An admin acting as the user (support) never takes a device slot.
  if (devices) {
    app.addHook('onRequest', async (request) => {
      if (!request.impersonatedBy) await devices.checkDevice(db, currentUser(request).id, request.sessionId!)
    })
  }

  app.post(
    '/sync/push',
    {
      // Published in the contract, so clients split their outbox to fit.
      bodyLimit: SYNC_PUSH_MAX_BYTES,
      schema: { tags: ['sync'], body: syncPushBodySchema, response: { 200: syncPushResultSchema } }
    },
    async (request) => ({
      results: await pushMutations(db, currentUser(request).id, request.body.mutations, {
        entitlements,
        originSession: request.sessionId
      })
    })
  )

  app.get(
    '/sync/pull',
    { schema: { tags: ['sync'], querystring: syncPullQuerySchema, response: { 200: syncPullResultSchema } } },
    async (request) => pullChanges(db, currentUser(request).id, request.query.since, request.query.limit)
  )

  if (live) {
    const { hub, options } = live
    // Shutdown (a deploy): every device is asked to come back after a jittered delay, so they spread
    // over the replicas still running instead of all reconnecting in the same second.
    app.addHook('preClose', async () => {
      const spread = options?.reconnectSpreadMs ?? LIVE_DEFAULTS.reconnectSpreadMs
      const random = options?.random ?? Math.random
      hub.closeAll(() => Math.round(random() * spread))
    })

    app.get('/sync/events', { schema: { tags: ['sync'] } }, async (request, reply) => {
      // Only devices holding a sync place get here (the hooks above); it holds no database handle.
      reply.hijack()
      // Gone while it was being checked: its 'close' has passed, so nothing would ever remove it.
      if (request.raw.destroyed || reply.raw.destroyed) return
      reply.raw.writeHead(200, {
        ...(reply.getHeaders() as Record<string, string>),
        // Hijacked replies skip onSend, which sets it everywhere else.
        'x-request-id': request.id,
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        'x-accel-buffering': 'no',
        // Never reused for another request: when the stream ends, so does the connection (a kept-alive
        // one would hold a shutdown open).
        connection: 'close'
      })
      let remove = () => {}
      // However it ends (the device leaves, its lifetime, a sign-out, shutdown), it leaves the hub.
      const stream = openLiveStream(reply.raw, {
        userId: currentUser(request).id,
        sessionId: request.sessionId!,
        sessionExpiresAt: request.sessionExpiresAt!,
        options,
        onDispose: () => remove()
      })
      remove = hub.add(stream)
      reply.raw.on('close', () => stream.dispose())
    })
  }
}

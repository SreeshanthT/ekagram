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
}

/** The sync protocol (ADR 0004): POST /sync/push and GET /sync/pull. */
export const syncRoutes: FastifyPluginAsyncZod<SyncRoutesOptions> = async (app, { db, entitlements, devices }) => {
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
      results: await pushMutations(db, currentUser(request).id, request.body.mutations, { entitlements })
    })
  )

  app.get(
    '/sync/pull',
    { schema: { tags: ['sync'], querystring: syncPullQuerySchema, response: { 200: syncPullResultSchema } } },
    async (request) => pullChanges(db, currentUser(request).id, request.query.since, request.query.limit)
  )
}

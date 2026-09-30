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
import { pushMutations, type SyncEntitlements } from './push'

export interface SyncRoutesOptions {
  db: Db
  entitlements?: SyncEntitlements
}

/** The sync protocol (ADR 0004): POST /sync/push and GET /sync/pull. */
export const syncRoutes: FastifyPluginAsyncZod<SyncRoutesOptions> = async (app, { db, entitlements }) => {
  // onRequest, not preHandler: reject anonymous requests before their body is parsed or validated.
  app.addHook('onRequest', app.requireUser)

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

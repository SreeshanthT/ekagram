import { randomBytes, randomUUID } from 'node:crypto'
import {
  calendarConnectionSchema,
  calendarConnectSchema,
  calendarConnectStartSchema,
  calendarFinishResultSchema,
  calendarFinishSchema,
  type CalendarConnection,
  type CalendarConnectOutcome
} from '@ekagram/contract'
import { and, eq, lt, sql } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { currentUser } from '../auth/plugin'
import type { Config } from '../config'
import type { Db } from '../db/client'
import { calendarConnections, calendarOauthStates } from '../db/schema'
import { AppError } from '../errors'
import { htmlMessagePage } from '../htmlPage'
import { decryptToken, encryptToken } from './crypto'
import {
  consentUrl,
  exchangeCode,
  hasCalendarScopes,
  pkcePair,
  revokeToken,
  type GoogleClient,
  type GoogleTokens
} from './googleAuth'

// Connecting a Google Calendar (#146), in two steps so that only the account that started can finish:
// 1. A signed-in app asks for Google's consent page, saying where the answer should come back to (a
//    web app page, or the desktop's loopback listener). The server keeps a one-time state for it.
// 2. Google returns the browser to the callback, which hands the code on to that page untouched. The
//    signed-in app then finishes: the server checks the state is that account's, trades the code
//    (with the PKCE verifier only it has) for tokens and keeps them, encrypted.
// A consent link shared with someone else therefore can't attach their calendar to this account (they
// would finish as themselves, or not at all). Disconnecting deletes the tokens and revokes them.

/** How long a consent page may stay open. */
const STATE_TTL_MS = 15 * 60 * 1000

export const CALLBACK_PATH = '/calendar/google/callback'

export function googleClient(config: Config): GoogleClient | null {
  if (!config.google) return null
  return {
    ...config.google,
    endpoints: config.googleEndpoints,
    redirectUri: `${config.publicUrl}${CALLBACK_PATH}`
  }
}

/** The connection as the apps see it. */
export async function calendarConnection(db: Db, config: Config, userId: string): Promise<CalendarConnection> {
  const [row] = await db.select().from(calendarConnections).where(eq(calendarConnections.userId, userId))
  return {
    available: config.google !== null,
    connected: row !== undefined,
    email: row?.googleEmail ?? null,
    status: row?.status ?? null,
    lastSyncedAt: row?.lastSyncedAt?.toISOString() ?? null,
    lastError: row?.lastError ?? null,
    skipped: row?.skipped ?? 0
  }
}

const isLoopback = (url: URL) => url.protocol === 'http:' && url.hostname === '127.0.0.1'

/** Where Google's answer may be handed back to: a page of one of the apps, or the desktop's loopback
 *  listener (anything there can only pass the code back to the server for this account to finish). */
function trustedReturn(config: Config, returnTo: string): boolean {
  const url = new URL(returnTo)
  if (isLoopback(url)) return true
  const appOrigin = config.appUrl ? new URL(config.appUrl).origin : null
  return config.trustedOrigins.includes(url.origin) || url.origin === appOrigin
}

export const calendarRoutes: FastifyPluginAsyncZod<{ db: Db; config: Config }> = async (app, { db, config }) => {
  const client = googleClient(config)
  const key = config.calendarTokenKey

  /** Ends a grant at Google, without waiting on or failing for it. Google revokes the whole grant
   *  (every token for that Google account and this app), so only call it for a grant nothing uses. */
  const revokeInBackground = (token: string) => {
    if (!client) return
    revokeToken(client, token).catch((err) => app.log.warn({ err }, 'Failed to revoke a Google Calendar token'))
  }

  app.get(
    '/calendar/google',
    { onRequest: app.requireUser, schema: { tags: ['calendar'], response: { 200: calendarConnectionSchema } } },
    async (request) => calendarConnection(db, config, currentUser(request).id)
  )

  app.post(
    '/calendar/google/connect',
    {
      onRequest: app.requireUser,
      config: { rateLimitBudget: 'auth' },
      schema: { tags: ['calendar'], body: calendarConnectSchema, response: { 200: calendarConnectStartSchema } }
    },
    async (request) => {
      if (!client) throw new AppError(503, 'unavailable', 'Google Calendar isn’t set up on this server')
      const user = currentUser(request)
      const { returnTo } = request.body
      if (!trustedReturn(config, returnTo)) {
        throw new AppError(400, 'bad_request', 'returnTo must be a page of one of the Ekagram apps')
      }
      const now = new Date()
      await db.delete(calendarOauthStates).where(lt(calendarOauthStates.expiresAt, now))
      const state = randomBytes(32).toString('base64url')
      const { verifier, challenge } = pkcePair()
      await db.insert(calendarOauthStates).values({
        state,
        userId: user.id,
        codeVerifier: verifier,
        returnTo,
        expiresAt: new Date(now.getTime() + STATE_TTL_MS)
      })
      return { url: consentUrl(client, state, challenge, user.email) }
    }
  )

  // Public: Google sends the browser here. It only passes Google's answer on to the page the app
  // named (nothing is used up here, so a link prefetcher can't spoil it); the app finishes.
  app.get(
    CALLBACK_PATH,
    {
      exposeHeadRoute: false,
      config: { rateLimitBudget: 'auth' },
      schema: {
        hide: true,
        querystring: z.object({
          state: z.string().max(200).optional(),
          code: z.string().max(2000).optional(),
          error: z.string().max(200).optional()
        })
      }
    },
    async (request, reply) => {
      const { state, code, error } = request.query
      const [pending] = state
        ? await db.select().from(calendarOauthStates).where(eq(calendarOauthStates.state, state))
        : []
      if (!pending?.returnTo) {
        return htmlMessagePage(reply, 400, 'This link has expired', 'Connect again from Ekagram’s settings.')
      }
      const back = new URL(pending.returnTo)
      if (pending.expiresAt.getTime() < Date.now()) back.searchParams.set('calendar', 'expired')
      else if (error || !code) back.searchParams.set('calendar', 'cancelled')
      else {
        back.searchParams.set('calendar_state', pending.state)
        back.searchParams.set('calendar_code', code)
      }
      return reply.redirect(back.toString())
    }
  )

  app.post(
    '/calendar/google/finish',
    {
      onRequest: app.requireUser,
      config: { rateLimitBudget: 'auth' },
      schema: { tags: ['calendar'], body: calendarFinishSchema, response: { 200: calendarFinishResultSchema } }
    },
    async (request) => {
      const userId = currentUser(request).id
      const { state, code } = request.body
      const result = (outcome: CalendarConnectOutcome) =>
        calendarConnection(db, config, userId).then((connection) => ({ outcome, connection }))

      // Only this account's own, live consent: anyone else's state finds nothing here.
      const [pending] = await db
        .delete(calendarOauthStates)
        .where(and(eq(calendarOauthStates.state, state), eq(calendarOauthStates.userId, userId)))
        .returning()
      if (!pending || pending.expiresAt.getTime() < Date.now()) return result('expired')
      if (!client) return result('failed')

      let tokens: GoogleTokens
      try {
        tokens = await exchangeCode(client, code, pending.codeVerifier)
      } catch (err) {
        request.log.error({ err }, 'Failed to finish connecting Google Calendar')
        return result('failed')
      }
      // Not kept. Not revoked either: revoking would end the whole grant, which a connection already
      // working for this Google account may be using.
      if (!tokens.refreshToken) return result('failed')
      if (!hasCalendarScopes(tokens.scope)) return result('missing_permission')

      const now = new Date()
      const fields = {
        generation: randomUUID(),
        googleEmail: tokens.email,
        scope: tokens.scope,
        refreshToken: encryptToken(key, userId, tokens.refreshToken),
        accessToken: encryptToken(key, userId, tokens.accessToken),
        accessExpiresAt: tokens.expiresAt,
        status: 'ok' as const,
        lastError: null,
        skipped: 0,
        updatedAt: now
      }
      let previous: typeof calendarConnections.$inferSelect | undefined
      try {
        // One connect at a time per account, so two finishing together can't each lose the other's.
        previous = await db.transaction(async (tx) => {
          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'ekagram.calendar:' + userId}, 0))`)
          const [old] = await tx.select().from(calendarConnections).where(eq(calendarConnections.userId, userId))
          await tx
            .insert(calendarConnections)
            .values({ userId, createdAt: now, ...fields })
            .onConflictDoUpdate({ target: calendarConnections.userId, set: fields })
          return old
        })
      } catch (err) {
        request.log.error({ err }, 'Failed to save a Google Calendar connection')
        // Nothing uses the new grant (unless it's this Google account's, already connected): end it.
        revokeInBackground(tokens.refreshToken)
        return result('failed')
      }
      // A different Google account replaced: its grant is no longer used. The same account's is the
      // grant just stored, so it stays.
      if (previous && previous.googleEmail !== tokens.email) {
        const old = decryptToken(key, userId, previous.refreshToken)
        if (old) revokeInBackground(old)
      }
      return result('connected')
    }
  )

  app.delete(
    '/calendar/google',
    { onRequest: app.requireUser, schema: { tags: ['calendar'], response: { 204: z.null() } } },
    async (request, reply) => {
      const userId = currentUser(request).id
      const [removed] = await db.delete(calendarConnections).where(eq(calendarConnections.userId, userId)).returning()
      await db.delete(calendarOauthStates).where(eq(calendarOauthStates.userId, userId))
      const token = removed ? decryptToken(key, userId, removed.refreshToken) : null
      if (token) revokeInBackground(token)
      return reply.status(204).send(null)
    }
  )
}

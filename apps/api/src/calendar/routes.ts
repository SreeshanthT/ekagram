import { randomBytes, randomUUID } from 'node:crypto'
import {
  calendarConnectionSchema,
  calendarConnectSchema,
  calendarConnectStartSchema,
  type CalendarConnection
} from '@ekagram/contract'
import { and, eq, lt } from 'drizzle-orm'
import type { FastifyReply } from 'fastify'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { currentUser } from '../auth/plugin'
import type { Config } from '../config'
import type { Db } from '../db/client'
import { calendarConnections, calendarOauthStates } from '../db/schema'
import { AppError } from '../errors'
import { escapeHtml } from '../mail/mailer'
import { decryptToken, encryptToken } from './crypto'
import { consentUrl, exchangeCode, hasCalendarScopes, pkcePair, revokeToken, type GoogleClient } from './googleAuth'

// Connecting a Google Calendar (#146). An app asks for Google's consent page; the person agrees there;
// Google returns the browser to the callback, which keeps the tokens (encrypted) and goes back to the
// app's page - or, for the desktop (whose browser isn't the app), says the tab can be closed.
// Disconnecting deletes the tokens and revokes them at Google.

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

/** Whether a page may be returned to after consent: one of the apps' origins. */
function trustedReturn(config: Config, returnTo: string): boolean {
  const origin = new URL(returnTo).origin
  const appOrigin = config.appUrl ? new URL(config.appUrl).origin : null
  return config.trustedOrigins.includes(origin) || origin === appOrigin
}

type Outcome = 'connected' | 'cancelled' | 'missing_permission' | 'expired' | 'failed'

const PAGES: Record<Outcome, [string, string]> = {
  connected: ['Google Calendar is connected', 'You can close this tab and go back to Ekagram.'],
  cancelled: ['Google Calendar wasn’t connected', 'You can close this tab, and connect again from Ekagram’s settings.'],
  missing_permission: [
    'Ekagram needs permission for your calendar',
    'Connect again from Ekagram’s settings, and leave the calendar boxes ticked on Google’s page.'
  ],
  expired: ['This link has expired', 'Connect again from Ekagram’s settings.'],
  failed: ['Google Calendar couldn’t be connected', 'Something went wrong. Try again from Ekagram’s settings.']
}

function resultPage(reply: FastifyReply, outcome: Outcome) {
  const [title, message] = PAGES[outcome]
  return reply
    .status(outcome === 'connected' || outcome === 'cancelled' ? 200 : 400)
    .type('text/html; charset=utf-8')
    .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'")
    .send(
      '<!doctype html><meta charset="utf-8"><title>Ekagram</title>' +
        '<body style="font:16px system-ui;margin:4rem auto;max-width:32rem;text-align:center">' +
        `<h1 style="font-size:1.4rem">${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></body>`
    )
}

export const calendarRoutes: FastifyPluginAsyncZod<{ db: Db; config: Config }> = async (app, { db, config }) => {
  const client = googleClient(config)
  const key = config.calendarTokenKey

  /** Revokes a stored refresh token at Google, without waiting on or failing for it. */
  const revokeStored = (userId: string, stored: string) => {
    const token = decryptToken(key, userId, stored)
    if (client && token) {
      revokeToken(client, token).catch((err) => app.log.warn({ err }, 'Failed to revoke a Google Calendar token'))
    }
  }

  app.get(
    '/calendar/google',
    {
      onRequest: app.requireUser,
      schema: { tags: ['calendar'], response: { 200: calendarConnectionSchema } }
    },
    async (request) => calendarConnection(db, config, currentUser(request).id)
  )

  app.post(
    '/calendar/google/connect',
    {
      onRequest: app.requireUser,
      schema: { tags: ['calendar'], body: calendarConnectSchema, response: { 200: calendarConnectStartSchema } }
    },
    async (request) => {
      if (!client) throw new AppError(503, 'unavailable', 'Google Calendar isn’t set up on this server')
      const user = currentUser(request)
      const { returnTo } = request.body
      if (returnTo && !trustedReturn(config, returnTo)) {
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
        returnTo: returnTo ?? null,
        expiresAt: new Date(now.getTime() + STATE_TTL_MS)
      })
      return { url: consentUrl(client, state, challenge, user.email) }
    }
  )

  // Public: Google sends the browser here, and it may not be signed in (the desktop's flow). The state,
  // which only the person who started connecting has, says whose calendar this is.
  app.get(
    CALLBACK_PATH,
    {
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
        ? await db.delete(calendarOauthStates).where(eq(calendarOauthStates.state, state)).returning()
        : []
      if (!pending || pending.expiresAt.getTime() < Date.now()) return resultPage(reply, 'expired')

      const finish = (outcome: Outcome) => {
        if (!pending.returnTo) return resultPage(reply, outcome)
        const back = new URL(pending.returnTo)
        back.searchParams.set('calendar', outcome)
        return reply.redirect(back.toString())
      }
      if (error || !code) return finish('cancelled')
      if (!client) return finish('failed')

      let tokens
      try {
        tokens = await exchangeCode(client, code, pending.codeVerifier)
      } catch (err) {
        request.log.error({ err }, 'Failed to finish connecting Google Calendar')
        return finish('failed')
      }
      if (!hasCalendarScopes(tokens.scope) || !tokens.refreshToken) {
        revokeToken(client, tokens.accessToken).catch(() => {})
        return finish(tokens.refreshToken ? 'missing_permission' : 'failed')
      }

      const userId = pending.userId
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
      // Connecting again replaces the connection (and its tokens, which are revoked).
      const [previous] = await db.select().from(calendarConnections).where(eq(calendarConnections.userId, userId))
      await db
        .insert(calendarConnections)
        .values({ userId, createdAt: now, ...fields })
        .onConflictDoUpdate({ target: calendarConnections.userId, set: fields })
      if (previous) revokeStored(userId, previous.refreshToken)
      return finish('connected')
    }
  )

  app.delete(
    '/calendar/google',
    { onRequest: app.requireUser, schema: { tags: ['calendar'], response: { 204: z.null() } } },
    async (request, reply) => {
      const userId = currentUser(request).id
      const [removed] = await db.delete(calendarConnections).where(eq(calendarConnections.userId, userId)).returning()
      await db.delete(calendarOauthStates).where(and(eq(calendarOauthStates.userId, userId)))
      if (removed) revokeStored(userId, removed.refreshToken)
      return reply.status(204).send(null)
    }
  )
}

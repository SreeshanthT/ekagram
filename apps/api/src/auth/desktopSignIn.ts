import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { fromNodeHeaders } from 'better-auth/node'
import { and, eq, gt } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import type { Config } from '../config'
import type { Db } from '../db/client'
import { sessions, users, verifications } from '../db/schema'
import { AppError, notFound } from '../errors'
import { SESSION_EXPIRES_IN_SECONDS, sessionCookieName, usesSecureCookies, type Auth } from './auth'

// Signing in to the desktop app with Google (#187), through the system browser:
//
//   1. The app listens on 127.0.0.1:<port> and opens GET /desktop-sign-in/start?provider&port&state.
//   2. That starts Better Auth's Google sign-in in the browser; Google returns to /auth/callback/google,
//      which signs the browser in and continues to GET /desktop-sign-in/finish.
//   3. finish creates a separate session for the desktop, ends the browser's (it was only a means to
//      an end), and redirects to http://127.0.0.1:<port>/callback with the app's `state` and a
//      single-use code valid for 3 minutes. Only a hash of the code is stored.
//   4. The app checks `state` and trades the code for its token: POST /desktop-sign-in/exchange.
//
// The token never appears in a URL, the browser's history or logs: only the short-lived code does,
// and only towards the loopback address (never another host, so no open redirect).

const CODE_TTL_MS = 3 * 60 * 1000
const CODE_PREFIX = 'desktop-sign-in:'
/** What the desktop's session reports as its user agent (see describeDevice in the UI). */
export const DESKTOP_USER_AGENT = 'Ekagram desktop'

const hash = (code: string) => createHash('sha256').update(code).digest('base64url')

const handoff = {
  port: z.coerce.number().int().min(1024).max(65_535),
  state: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/)
}

export const desktopSignInRoutes: FastifyPluginAsyncZod<{ auth: Auth; db: Db; config: Config }> = async (
  app,
  { auth, db, config }
) => {
  const finishUrl = (port: number, state: string) =>
    `${config.publicUrl}/desktop-sign-in/finish?${new URLSearchParams({ port: String(port), state })}`
  const loopback = (port: number, params: Record<string, string>) =>
    `http://127.0.0.1:${port}/callback?${new URLSearchParams(params)}`

  app.get(
    '/desktop-sign-in/providers',
    {
      config: { rateLimitBudget: 'auth' },
      schema: { tags: ['account'], response: { 200: z.object({ google: z.boolean() }) } }
    },
    async () => ({ google: config.google !== null })
  )

  app.get(
    '/desktop-sign-in/start',
    {
      config: { rateLimitBudget: 'auth' },
      schema: { hide: true, querystring: z.object({ provider: z.literal('google'), ...handoff }) }
    },
    async (request, reply) => {
      if (!config.google) throw notFound('Google sign-in is not configured')
      const { port, state } = request.query
      // Started by the server on the app's behalf, so it presents the API's own origin.
      const response = await auth.api.signInSocial({
        body: { provider: 'google', callbackURL: finishUrl(port, state), errorCallbackURL: finishUrl(port, state) },
        headers: new Headers({ origin: new URL(config.publicUrl).origin }),
        asResponse: true
      })
      const body = (await response.json()) as { url?: string }
      if (!response.ok || !body.url) throw new AppError(503, 'unavailable', "Couldn't start Google sign-in")
      // The OAuth state cookie Better Auth just set must reach the browser for the callback.
      const cookies = response.headers.getSetCookie()
      if (cookies.length > 0) reply.header('set-cookie', cookies)
      return reply.redirect(body.url)
    }
  )

  app.get(
    '/desktop-sign-in/finish',
    {
      config: { rateLimitBudget: 'auth' },
      schema: { hide: true, querystring: z.object({ ...handoff, error: z.string().max(200).optional() }) }
    },
    async (request, reply) => {
      const { port, state, error } = request.query
      const browser = error ? null : await auth.api.getSession({ headers: fromNodeHeaders(request.headers) })
      if (!browser) {
        // Cancelled at Google, or the browser session is missing: tell the app, which is waiting.
        return reply.redirect(loopback(port, { state, error: error === 'access_denied' ? 'cancelled' : 'failed' }))
      }

      const now = new Date()
      const desktopToken = randomBytes(32).toString('base64url')
      const code = randomBytes(32).toString('base64url')
      await db.transaction(async (tx) => {
        await tx.insert(sessions).values({
          id: randomUUID(),
          token: desktopToken,
          userId: browser.user.id,
          expiresAt: new Date(now.getTime() + SESSION_EXPIRES_IN_SECONDS * 1000),
          userAgent: DESKTOP_USER_AGENT,
          ipAddress: request.ip,
          createdAt: now,
          updatedAt: now
        })
        await tx.insert(verifications).values({
          id: randomUUID(),
          identifier: CODE_PREFIX + hash(code),
          value: desktopToken,
          expiresAt: new Date(now.getTime() + CODE_TTL_MS),
          createdAt: now,
          updatedAt: now
        })
        // The browser was only the way to Google: sign it out again.
        await tx.delete(sessions).where(eq(sessions.token, browser.session.token))
      })
      const secure = usesSecureCookies(config) ? '; Secure' : ''
      reply.header('set-cookie', `${sessionCookieName(config)}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`)
      return reply.redirect(loopback(port, { state, code }))
    }
  )

  app.post(
    '/desktop-sign-in/exchange',
    {
      config: { rateLimitBudget: 'auth' },
      schema: {
        tags: ['account'],
        body: z.object({ code: z.string().min(20).max(100) }),
        response: {
          200: z.object({
            token: z.string(),
            user: z.object({ id: z.string(), email: z.string(), name: z.string() })
          })
        }
      }
    },
    async (request) => {
      // Single use: deleting it is what claims it.
      const [claimed] = await db
        .delete(verifications)
        .where(
          and(
            eq(verifications.identifier, CODE_PREFIX + hash(request.body.code)),
            gt(verifications.expiresAt, new Date())
          )
        )
        .returning({ token: verifications.value })
      if (!claimed) throw new AppError(400, 'bad_request', 'This sign-in code is invalid or has expired')
      const [row] = await db
        .select({ id: users.id, email: users.email, name: users.name })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(eq(sessions.token, claimed.token))
      if (!row) throw new AppError(400, 'bad_request', 'This sign-in code is invalid or has expired')
      return { token: claimed.token, user: row }
    }
  )
}

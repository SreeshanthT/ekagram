import { htmlMessagePage } from '../htmlPage'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { fromNodeHeaders } from 'better-auth/node'
import { and, eq, gt, like } from 'drizzle-orm'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import type { Config } from '../config'
import type { Db } from '../db/client'
import { sessions, users, verifications } from '../db/schema'
import { AppError, notFound } from '../errors'
import { SESSION_EXPIRES_IN_SECONDS, sessionCookieName, usesSecureCookies, type Auth } from './auth'

// Signing in to the desktop app with Google (#187), through the system browser (RFC 8252):
//
//   1. The app listens on 127.0.0.1:<port>, makes a random `state` and a PKCE-style verifier, and
//      opens GET /desktop-sign-in/start?provider&port&state&challenge (challenge = SHA-256 of the
//      verifier). start records that request server-side, gives this browser a single-use cookie
//      pointing at it, and begins Better Auth's Google sign-in.
//   2. Google returns to /auth/callback/google, which signs the browser in and continues to
//      GET /desktop-sign-in/finish. finish only works with that cookie (a page elsewhere can't send a
//      browser here with a port of its choosing), takes the port and state from the record, issues a
//      single-use code valid for 3 minutes (stored hashed), signs the browser out again, and
//      redirects to http://127.0.0.1:<port>/callback with the code and the app's state.
//   3. The app checks state and trades the code, with its verifier, for a new session:
//      POST /desktop-sign-in/exchange. Without the verifier the code is useless, so another local
//      program catching the redirect gets nothing. The session exists only once the code is claimed.
//
// The token never appears in a URL, the browser's history or logs. Better Auth's own OAuth errors
// come back through GET /desktop-sign-in/error (its errorURL), so a waiting app always hears back.

const START_TTL_MS = 10 * 60 * 1000
const CODE_TTL_MS = 3 * 60 * 1000
const START_PREFIX = 'desktop-start:'
export const CODE_PREFIX = 'desktop-code:'
const HANDOFF_COOKIE = 'ekagram.desktop_sign_in'
/** What the desktop's session reports as its user agent (see describeDevice in the UI). */
export const DESKTOP_USER_AGENT = 'Ekagram desktop'

const sha256 = (value: string) => createHash('sha256').update(value).digest('base64url')
const base64url = (min: number, max: number) => z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${min},${max}}$`))

interface StartRecord {
  state: string
  port: number
  challenge: string
}

function readCookie(request: FastifyRequest, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) return decodeURIComponent(rest.join('='))
  }
  return undefined
}

export const desktopSignInRoutes: FastifyPluginAsyncZod<{ auth: Auth; db: Db; config: Config }> = async (
  app,
  { auth, db, config }
) => {
  const secure = usesSecureCookies(config) ? '; Secure' : ''
  const handoffCookie = (value: string, maxAge: number) =>
    `${HANDOFF_COOKIE}=${value}; Path=/desktop-sign-in; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`
  const loopback = (port: number, params: Record<string, string>) =>
    `http://127.0.0.1:${port}/callback?${new URLSearchParams(params)}`

  /** The sign-in this browser started (single use: claiming it removes it), or null. */
  async function claimStart(request: FastifyRequest): Promise<StartRecord | null> {
    const nonce = readCookie(request, HANDOFF_COOKIE)
    if (!nonce || !/^[A-Za-z0-9_-]{20,100}$/.test(nonce)) return null
    const [row] = await db
      .delete(verifications)
      .where(and(eq(verifications.identifier, START_PREFIX + sha256(nonce)), gt(verifications.expiresAt, new Date())))
      .returning({ value: verifications.value })
    return row ? (JSON.parse(row.value) as StartRecord) : null
  }

  const notFromApp = (reply: FastifyReply) =>
    htmlMessagePage(reply, 400, 'This sign-in has expired', 'Start it again from the Ekagram app.')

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
      schema: {
        hide: true,
        querystring: z.object({
          provider: z.literal('google'),
          port: z.coerce.number().int().min(1024).max(65_535),
          state: base64url(16, 128),
          challenge: base64url(43, 43)
        })
      }
    },
    async (request, reply) => {
      if (!config.google) throw notFound('Google sign-in is not configured')
      const { port, state, challenge } = request.query
      const nonce = randomBytes(32).toString('base64url')
      const now = new Date()
      const record: StartRecord = { state, port, challenge }
      await db.insert(verifications).values({
        id: randomUUID(),
        identifier: START_PREFIX + sha256(nonce),
        value: JSON.stringify(record),
        expiresAt: new Date(now.getTime() + START_TTL_MS),
        createdAt: now,
        updatedAt: now
      })
      // Started by the server on the app's behalf, so it presents the API's own origin.
      const finishUrl = `${config.publicUrl}/desktop-sign-in/finish`
      const response = await auth.api.signInSocial({
        body: { provider: 'google', callbackURL: finishUrl, errorCallbackURL: finishUrl },
        headers: new Headers({ origin: new URL(config.publicUrl).origin }),
        asResponse: true
      })
      const body = (await response.json()) as { url?: string }
      if (!response.ok || !body.url) throw new AppError(503, 'unavailable', "Couldn't start Google sign-in")
      // Better Auth's OAuth state cookie, and ours tying the browser to this request.
      reply.header('set-cookie', [...response.headers.getSetCookie(), handoffCookie(nonce, START_TTL_MS / 1000)])
      return reply.redirect(body.url)
    }
  )

  app.get(
    '/desktop-sign-in/finish',
    {
      config: { rateLimitBudget: 'auth' },
      // Only Google's result comes from the URL; everything else from the record this browser holds.
      schema: { hide: true, querystring: z.object({ error: z.string().optional() }).loose() }
    },
    async (request, reply) => {
      const start = await claimStart(request)
      if (!start) return notFromApp(reply)
      reply.header('set-cookie', handoffCookie('', 0))
      const { error } = request.query
      const browser = error ? null : await auth.api.getSession({ headers: fromNodeHeaders(request.headers) })
      const impersonated = (browser?.session as { impersonatedBy?: string | null } | undefined)?.impersonatedBy
      if (!browser || impersonated) {
        // Cancelled at Google, or no usable browser session: tell the app, which is waiting.
        return reply.redirect(
          loopback(start.port, { state: start.state, error: error === 'access_denied' ? 'cancelled' : 'failed' })
        )
      }

      const code = randomBytes(32).toString('base64url')
      const now = new Date()
      await db.transaction(async (tx) => {
        await tx.insert(verifications).values({
          id: randomUUID(),
          // The verifier's challenge travels with the code; the user id is the value (so erasing an
          // account also removes codes for it).
          identifier: `${CODE_PREFIX}${sha256(code)}:${start.challenge}`,
          value: browser.user.id,
          expiresAt: new Date(now.getTime() + CODE_TTL_MS),
          createdAt: now,
          updatedAt: now
        })
        // The browser was only the way to Google: sign it out again.
        await tx.delete(sessions).where(eq(sessions.token, browser.session.token))
      })
      reply.header('set-cookie', [
        handoffCookie('', 0),
        `${sessionCookieName(config)}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`
      ])
      return reply.redirect(loopback(start.port, { state: start.state, code }))
    }
  )

  /** Better Auth's errorURL for OAuth failures it hits before reaching finish (e.g. an expired state). */
  app.get(
    '/desktop-sign-in/error',
    { config: { rateLimitBudget: 'auth' }, schema: { hide: true } },
    async (request, reply) => {
      const start = await claimStart(request)
      if (!start) {
        // No desktop sign-in waiting: a web sign-in with Google went wrong. Back to its sign-in page.
        if (config.appUrl) return reply.redirect(`${config.appUrl}/sign-in?error=failed`)
        return notFromApp(reply)
      }
      reply.header('set-cookie', handoffCookie('', 0))
      return reply.redirect(loopback(start.port, { state: start.state, error: 'failed' }))
    }
  )

  app.post(
    '/desktop-sign-in/exchange',
    {
      config: { rateLimitBudget: 'auth' },
      schema: {
        tags: ['account'],
        body: z.object({ code: base64url(20, 100), verifier: base64url(43, 128) }),
        response: {
          200: z.object({
            token: z.string(),
            user: z.object({ id: z.string(), email: z.string(), name: z.string() })
          })
        }
      }
    },
    async (request) => {
      const invalid = () => new AppError(400, 'bad_request', 'This sign-in code is invalid or has expired')
      // Single use: deleting it is what claims it, so a wrong verifier also burns the code.
      const [claimed] = await db
        .delete(verifications)
        .where(
          and(
            like(verifications.identifier, `${CODE_PREFIX}${sha256(request.body.code)}:%`),
            gt(verifications.expiresAt, new Date())
          )
        )
        .returning({ identifier: verifications.identifier, userId: verifications.value })
      if (!claimed) throw invalid()
      const challenge = claimed.identifier.slice(claimed.identifier.lastIndexOf(':') + 1)
      if (sha256(request.body.verifier) !== challenge) throw invalid()

      const [user] = await db
        .select({ id: users.id, email: users.email, name: users.name, banned: users.banned })
        .from(users)
        .where(eq(users.id, claimed.userId))
      if (!user) throw invalid()
      // This writes the session itself, past Better Auth's ban check: so it checks too (#157).
      if (user.banned) throw new AppError(403, 'forbidden', 'This account is suspended')
      const token = randomBytes(32).toString('base64url')
      const now = new Date()
      await db.insert(sessions).values({
        id: randomUUID(),
        token,
        userId: user.id,
        expiresAt: new Date(now.getTime() + SESSION_EXPIRES_IN_SECONDS * 1000),
        userAgent: DESKTOP_USER_AGENT,
        ipAddress: request.ip,
        createdAt: now,
        updatedAt: now
      })
      return { token, user: { id: user.id, email: user.email, name: user.name } }
    }
  )
}

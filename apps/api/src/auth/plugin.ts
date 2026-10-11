import { fromNodeHeaders } from 'better-auth/node'
import type { FastifyRequest } from 'fastify'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import fp from 'fastify-plugin'
import { AppError, notFound } from '../errors'
import { AUTH_BASE_PATH, type Auth } from './auth'

type Session = NonNullable<Awaited<ReturnType<Auth['api']['getSession']>>>

/** The authenticated user, attached to the request by `requireUser` / `requireAdmin`. */
export type AuthUser = Session['user']

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser
    /** The id of the session that authenticated the request (set with `user`). */
    sessionId?: string
    /** Set when an admin is acting as this user (admin plugin impersonation). */
    impersonatedBy?: string | null
    /** When that session expires (set with `user`). */
    sessionExpiresAt?: Date
  }
  interface FastifyInstance {
    /** Hook (use as onRequest, so it runs before body parsing and validation): 401 unless the request
     *  carries a valid session cookie or bearer token. */
    requireUser: (request: FastifyRequest) => Promise<void>
    /** Hook (onRequest): like requireUser, and 403 unless the user's role is admin. */
    requireAdmin: (request: FastifyRequest) => Promise<void>
    /** The signed-in user's id, or null (no session, or an expired one), for a public route that a
     *  session only narrows. Not counted as activity: apps call these in the background. */
    optionalUser: (request: FastifyRequest) => Promise<string | null>
  }
}

/** The authenticated user; only call from a handler behind `requireUser` or `requireAdmin`. */
export function currentUser(request: FastifyRequest): AuthUser {
  if (!request.user) throw new Error('currentUser() used on a route without an auth preHandler')
  return request.user
}

/** Whether a request URL names one of Better Auth's admin endpoints, however it's spelled
 *  (percent-encoded, doubled slashes, any case). */
export function isBetterAuthAdminPath(url: string): boolean {
  let path = url.split('?')[0]!
  try {
    path = decodeURIComponent(path)
  } catch {
    // Malformed escapes: judge the path as written.
  }
  path = path
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .toLowerCase()
  const base = AUTH_BASE_PATH.toLowerCase()
  return path === `${base}/admin` || path.startsWith(`${base}/admin/`)
}

const plugin: FastifyPluginAsyncZod<{
  auth: Auth
  publicUrl: string
  /** Called with the account behind each signed-in request (not an admin acting as it): analytics. */
  onActive?: (userId: string) => void
}> = async (app, { auth, publicUrl, onActive }) => {
  // Every Better Auth endpoint (sign-up/in/out, verification, password reset, OAuth callbacks,
  // sessions, admin). Its responses keep Better Auth's own shape, which its client libraries expect.
  app.route({
    method: ['GET', 'POST'],
    url: `${AUTH_BASE_PATH}/*`,
    // Better Auth's endpoints are documented by Better Auth; the catch-all stays out of our spec.
    schema: { hide: true },
    config: { rateLimitBudget: 'auth' },
    // Credentials, names, tokens and profile fields (an avatar is a URL to uploaded storage, not
    // inline data): far below the default, which leaves less to parse for requests nobody signed.
    bodyLimit: 64 * 1024,
    async handler(request, reply) {
      // Better Auth's admin endpoints (ban, set role, impersonate, set password, remove user…) have
      // no step-up and write no audit entry: none of it is reachable from outside (#153). The server
      // calls them itself, behind /admin routes that do both (ADR 0009).
      if (isBetterAuthAdminPath(request.url)) throw notFound('Not found')
      const headers = fromNodeHeaders(request.headers)
      // Rate limits key on this header: replace whatever the client sent with the IP Fastify
      // determined (which honours TRUST_PROXY), so it can't be spoofed.
      headers.set('x-forwarded-for', request.ip)
      const hasBody = request.method !== 'GET' && request.body !== undefined
      const response = await auth.handler(
        // PUBLIC_URL may carry a path prefix (e.g. behind a proxy serving the API under /api) that
        // Better Auth routes against, so append rather than resolve against it.
        new Request(`${publicUrl}${request.url}`, {
          method: request.method,
          headers,
          body: hasBody ? JSON.stringify(request.body) : undefined
        })
      )

      reply.status(response.status)
      for (const [key, value] of response.headers) {
        if (key !== 'set-cookie') reply.header(key, value)
      }
      const cookies = response.headers.getSetCookie()
      if (cookies.length > 0) reply.header('set-cookie', cookies)
      return reply.send(response.body ? Buffer.from(await response.arrayBuffer()) : null)
    }
  })

  const requireUser = async (request: FastifyRequest) => {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) })
    if (!session) throw new AppError(401, 'unauthorized', 'Authentication required')
    request.user = session.user
    request.sessionId = session.session.id
    request.sessionExpiresAt = new Date(session.session.expiresAt)
    request.impersonatedBy = (session.session as { impersonatedBy?: string | null }).impersonatedBy ?? null
    if (!request.impersonatedBy) onActive?.(session.user.id)
  }
  app.decorate('requireUser', requireUser)
  app.decorate('optionalUser', async (request: FastifyRequest) => {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) })
    return session?.user.id ?? null
  })
  app.decorate('requireAdmin', async (request: FastifyRequest) => {
    await requireUser(request)
    if (currentUser(request).role !== 'admin') throw new AppError(403, 'forbidden', 'Admin access required')
  })
}

/** Auth endpoints under /auth and the requireUser/requireAdmin guards. (GET /me and the other account
 *  routes are in src/account, which has the database.) */
export const authPlugin = fp(plugin, { name: 'auth' })

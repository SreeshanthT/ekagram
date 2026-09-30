import { accountSchema, type UserRole } from '@ekagram/contract'
import { fromNodeHeaders } from 'better-auth/node'
import type { FastifyRequest } from 'fastify'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import fp from 'fastify-plugin'
import { AppError } from '../errors'
import { AUTH_BASE_PATH, type Auth } from './auth'

type Session = NonNullable<Awaited<ReturnType<Auth['api']['getSession']>>>

/** The authenticated user, attached to the request by `requireUser` / `requireAdmin`. */
export type AuthUser = Session['user']

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser
  }
  interface FastifyInstance {
    /** Hook (use as onRequest, so it runs before body parsing and validation): 401 unless the request
     *  carries a valid session cookie or bearer token. */
    requireUser: (request: FastifyRequest) => Promise<void>
    /** Hook (onRequest): like requireUser, and 403 unless the user's role is admin. */
    requireAdmin: (request: FastifyRequest) => Promise<void>
  }
}

/** The authenticated user; only call from a handler behind `requireUser` or `requireAdmin`. */
export function currentUser(request: FastifyRequest): AuthUser {
  if (!request.user) throw new Error('currentUser() used on a route without an auth preHandler')
  return request.user
}

const plugin: FastifyPluginAsyncZod<{ auth: Auth; publicUrl: string }> = async (app, { auth, publicUrl }) => {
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
  }
  app.decorate('requireUser', requireUser)
  app.decorate('requireAdmin', async (request: FastifyRequest) => {
    await requireUser(request)
    if (currentUser(request).role !== 'admin') throw new AppError(403, 'forbidden', 'Admin access required')
  })

  app.get('/me', { onRequest: app.requireUser, schema: { response: { 200: accountSchema } } }, async (request) => {
    const user = currentUser(request)
    // Better Auth types role as a free string; anything that isn't exactly "admin" is a regular user.
    const role: UserRole = user.role === 'admin' ? 'admin' : 'user'
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      emailVerified: user.emailVerified,
      image: user.image ?? null,
      role,
      createdAt: user.createdAt.toISOString()
    }
  })
}

/** Auth endpoints under /auth, the requireUser/requireAdmin guards, and GET /me. */
export const authPlugin = fp(plugin, { name: 'auth' })

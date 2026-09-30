import cors from '@fastify/cors'
import helmet from '@fastify/helmet'
import rateLimit, { normalizeIP } from '@fastify/rate-limit'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Config } from './config'
import { AppError } from './errors'

/** Largest request body accepted by default. The biggest resource (a task with 200 subtasks and long
 *  notes) is well under it; a route that takes more (uploads, sync batches) raises its own `bodyLimit`. */
export const BODY_LIMIT_BYTES = 512 * 1024

/**
 * Requests per client IP (IPv6 grouped by /64, one customer's network) per window, by budget. A route picks its budget with
 * `config: { rateLimitBudget }`; otherwise safe methods use `read` and everything else `write`.
 * `false` exempts a route (health checks, which the platform polls).
 *
 * Counters live in memory, so with several instances the effective limit is that many times higher;
 * Better Auth's own, stricter per-endpoint limits (sign-in, sign-up, emails) are stored in Postgres and
 * hold across instances.
 */
export const RATE_LIMITS = {
  /** Account endpoints: an outer ring in front of Better Auth's own limits, so floods never reach the DB. */
  auth: { max: 60, windowMs: 60_000 },
  read: { max: 300, windowMs: 60_000 },
  write: { max: 120, windowMs: 60_000 }
} satisfies Record<string, RateLimit>

export type RateLimitBudget = keyof typeof RATE_LIMITS
export interface RateLimit {
  max: number
  windowMs: number
}
export type RateLimits = Record<RateLimitBudget, RateLimit>

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Which rate-limit budget the route counts against; `false` exempts it. See RATE_LIMITS. */
    rateLimitBudget?: RateLimitBudget | false
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** Browser origins that may call the API: TRUSTED_ORIGINS plus the API's own origin. */
export function allowedOrigins(config: Pick<Config, 'publicUrl' | 'trustedOrigins'>): Set<string> {
  return new Set([new URL(config.publicUrl).origin, ...config.trustedOrigins])
}

function budgetFor(request: FastifyRequest): RateLimitBudget | false {
  const configured = request.routeOptions.config.rateLimitBudget
  if (configured !== undefined) return configured
  return SAFE_METHODS.has(request.method) ? 'read' : 'write'
}

/**
 * Security headers, CORS, origin checks and rate limits for every route (including 404s). Must be
 * registered before the routes, and before any route's own onRequest hooks (the auth guards), so a
 * flood of anonymous requests is limited before each one costs a session lookup.
 */
export async function registerSecurity(
  app: FastifyInstance,
  config: Pick<Config, 'publicUrl' | 'trustedOrigins'>,
  limits: RateLimits = RATE_LIMITS
) {
  await app.register(helmet, {
    // The API serves JSON only: nothing may load, frame or submit anything.
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"]
      }
    },
    // Other sites' pages use the API through CORS, which this header does not affect.
    crossOriginResourcePolicy: { policy: 'same-site' }
  })
  // The API reference page runs scripts and styles, so it keeps every header but the CSP (and is off
  // in production unless DOCS_ENABLED is set).
  app.addHook('onRoute', (route) => {
    if (route.url.startsWith('/docs')) {
      route.config = { ...route.config, helmet: { contentSecurityPolicy: false } } as typeof route.config
    }
  })

  const origins = allowedOrigins(config)
  await app.register(cors, {
    // Requests without an Origin (desktop, Android, curl, server-to-server) aren't CORS requests.
    origin: (origin, callback) => callback(null, origin === undefined || origins.has(origin)),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['authorization', 'content-type', 'x-request-id'],
    exposedHeaders: [
      'x-request-id',
      'retry-after',
      'x-ratelimit-limit',
      'x-ratelimit-remaining',
      'x-ratelimit-reset',
      'set-auth-token'
    ],
    maxAge: 600
  })

  // CORS only stops a browser from reading the response; the request itself still runs. Reject
  // state-changing requests from pages outside the allowlist outright (defence in depth on top of
  // SameSite cookies and the JSON-only body parser).
  app.addHook('onRequest', async (request) => {
    const origin = request.headers.origin
    if (origin !== undefined && !SAFE_METHODS.has(request.method) && !origins.has(origin)) {
      throw new AppError(403, 'forbidden', 'Origin not allowed')
    }
  })

  await app.register(rateLimit, {
    // Applied by the hook below rather than per route, so it runs before route-level guards.
    global: false,
    cache: 10_000,
    errorResponseBuilder: (_request, context) =>
      new AppError(429, 'rate_limited', `Too many requests, retry in ${context.after}`)
  })
  const limiters = Object.fromEntries(
    Object.entries(limits).map(([budget, { max, windowMs }]) => [
      budget,
      app.rateLimit({
        max,
        timeWindow: windowMs,
        keyGenerator: (request) => `${budget}:${normalizeIP(request.ip)}`
      })
    ])
  ) as Record<RateLimitBudget, ReturnType<FastifyInstance['rateLimit']>>

  app.addHook('onRequest', async function (request, reply) {
    const budget = budgetFor(request)
    if (budget !== false) await limiters[budget].call(this, request, reply)
  })
}

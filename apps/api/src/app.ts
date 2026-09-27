import { randomUUID } from 'node:crypto'
import Fastify, { type FastifyServerOptions } from 'fastify'
import { serializerCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod'
import type { Auth } from './auth/auth'
import { authPlugin } from './auth/plugin'
import type { Config } from './config'
import { errorHandler, notFoundHandler } from './errors'
import { healthRoutes, type ReadinessCheck } from './health'
import { validatorCompiler } from './validation'

export interface AppOptions {
  config: Config
  /** Dependencies `/readyz` must reach before the API takes traffic. */
  readinessChecks?: ReadinessCheck[]
  /** Accounts and sessions; without it, only the unauthenticated routes are registered. */
  auth?: Auth
}

/** Incoming request ids are reused only if they're short and plain, so they can't inject into logs. */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/

function loggerOptions(config: Config): FastifyServerOptions['logger'] {
  return {
    level: config.logLevel,
    // Pretty, colored lines locally; structured JSON (one object per line) everywhere else.
    ...(config.env === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
    redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]']
  }
}

/** Builds the Fastify app without listening, so tests can drive it with `app.inject()`. */
export async function buildApp({ config, readinessChecks = [], auth }: AppOptions) {
  const app = Fastify({
    logger: loggerOptions(config),
    trustProxy: config.trustProxy,
    requestIdHeader: false,
    genReqId: (req) => {
      const incoming = req.headers['x-request-id']
      return typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID()
    }
  }).withTypeProvider<ZodTypeProvider>()

  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  app.setErrorHandler(errorHandler)
  app.setNotFoundHandler(notFoundHandler)

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id)
  })

  await app.register(healthRoutes, { readinessChecks })
  if (auth) await app.register(authPlugin, { auth, publicUrl: config.publicUrl })

  return app
}

export type App = Awaited<ReturnType<typeof buildApp>>

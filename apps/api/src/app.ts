import { randomUUID } from 'node:crypto'
import Fastify, { type FastifyServerOptions, type RouteOptions } from 'fastify'
import { serializerCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod'
import type { Auth } from './auth/auth'
import { authPlugin } from './auth/plugin'
import type { Config } from './config'
import type { Db } from './db/client'
import { eventRoutes } from './resources/events'
import { noteRoutes } from './resources/notes'
import { projectRoutes, savedFilterRoutes } from './resources/projects'
import { focusSessionRoutes } from './resources/sessions'
import { settingsRoutes } from './resources/settings'
import { taskRoutes } from './resources/tasks'
import { syncRoutes, type SyncRoutesOptions } from './sync/routes'
import { accountRoutes } from './account/routes'
import { desktopSignInRoutes } from './auth/desktopSignIn'
import type { SyncEntitlements } from './sync/push'
import { createActivityRecorder } from './admin/activity'
import { adminInsightRoutes } from './admin/insightRoutes'
import { adminRoutes } from './admin/routes'
import { announcementRoutes } from './announcements/routes'
import { catalogRoutes } from './catalog/routes'
import { createRemoteConfigService } from './config/remoteConfig'
import { remoteConfigRoutes } from './config/routes'
import { adminUserRoutes } from './admin/userRoutes'
import { adminEntitlementRoutes, meEntitlementRoutes } from './entitlements/routes'
import { createEntitlementService, type EntitlementService } from './entitlements/service'
import { errorHandler, notFoundHandler } from './errors'
import { healthRoutes, type ReadinessCheck } from './health'
import { calendarRoutes } from './calendar/routes'
import { aiRoutes } from './ai/routes'
import { createAiGateway, providersFrom, type AiGateway } from './ai/gateway'
import { AI_FEATURES, type AiFeature } from './ai/features'
import type { BurstLimit } from './ai/abuse'
import { registerOpenApi } from './openapi-spec'
import { BODY_LIMIT_BYTES, registerSecurity, type RateLimits } from './security'
import { validatorCompiler } from './validation'
import { createStorage, type Storage } from './storage/storage'

export interface AppOptions {
  config: Config
  /** Dependencies `/readyz` must reach before the API takes traffic. */
  readinessChecks?: ReadinessCheck[]
  /** Accounts and sessions; without it, only the unauthenticated routes are registered. */
  auth?: Auth
  /** The database; with auth, enables the REST resources (tasks, projects, sessions, filters, settings). */
  db?: Db
  /** Replaces the rate-limit budgets (tests that make many requests from one address). */
  rateLimits?: RateLimits
  /** Plans and limits (#119); a fresh service over `db` by default. */
  entitlements?: EntitlementService
  /** Replaces the plan limits on sync pushes (tests of the push protocol itself). */
  syncEntitlements?: SyncEntitlements
  /** Called for every route as it's registered (tests use it to sweep all routes). */
  onRoute?: (route: RouteOptions) => void
  /** The AI gateway (#147); by default the providers in the config. */
  ai?: AiGateway
  /** The AI features answered; AI_FEATURES by default (tests add their own). */
  aiFeatures?: AiFeature[]
  /** The per-account burst limit on AI requests (tests that make many). */
  aiBurst?: BurstLimit
  /** Real-time sync (#245): the hub GET /sync/events registers streams with (none: no route). */
  live?: SyncRoutesOptions['live']
  /** Object storage for catalog files (#154); by default the one in the config (null: none). */
  storage?: Storage | null
  /** A catalog upload is ready to be processed (#155): the server runs its worker at once. */
  onCatalogQueued?: () => void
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
export async function buildApp({
  config,
  readinessChecks = [],
  auth,
  db,
  rateLimits,
  onRoute,
  entitlements,
  syncEntitlements,
  ai,
  aiFeatures,
  aiBurst,
  live,
  storage,
  onCatalogQueued
}: AppOptions) {
  const app = Fastify({
    logger: loggerOptions(config),
    // A hop count means "trust the N nearest proxies", which is proxy-addr's rule for numbers.
    trustProxy:
      typeof config.trustProxy === 'number'
        ? (_address: string, hop: number) => hop < (config.trustProxy as number)
        : config.trustProxy,
    bodyLimit: BODY_LIMIT_BYTES,
    requestIdHeader: false,
    genReqId: (req) => {
      const incoming = req.headers['x-request-id']
      return typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID()
    }
  }).withTypeProvider<ZodTypeProvider>()

  if (onRoute) app.addHook('onRoute', onRoute)
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  app.setErrorHandler(errorHandler)
  app.setNotFoundHandler(notFoundHandler)

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id)
  })

  await registerSecurity(app, config, rateLimits)
  await registerOpenApi(app, config)
  await app.register(healthRoutes, { readinessChecks })
  if (auth) {
    await app.register(authPlugin, {
      auth,
      publicUrl: config.publicUrl,
      // Which days each account is used (#161): daily and monthly active counts.
      ...(db
        ? { onActive: createActivityRecorder(db, (err) => app.log.warn({ err }, 'Could not record account activity')) }
        : {})
    })
  }
  if (auth && db) {
    const service = entitlements ?? createEntitlementService()
    await app.register(accountRoutes, { db })
    for (const routes of [
      taskRoutes,
      projectRoutes,
      savedFilterRoutes,
      noteRoutes,
      eventRoutes,
      focusSessionRoutes,
      settingsRoutes
    ]) {
      await app.register(routes, { db, entitlements: service })
    }
    await app.register(meEntitlementRoutes, { db, entitlements: service })
    // Remote config (#159): GET /config for every app, the admin editor, and the AI kill switch.
    const remoteConfigService = createRemoteConfigService(db, {
      onError: (err) => app.log.warn({ err }, 'Could not read the remote config; using the last copy')
    })
    await app.register(remoteConfigRoutes, { db, service: remoteConfigService })
    await app.register(announcementRoutes, { db, entitlements: service })
    await app.register(catalogRoutes, {
      db,
      entitlements: service,
      storage: storage !== undefined ? storage : config.storage ? createStorage(config.storage) : null,
      onQueued: onCatalogQueued
    })
    await app.register(aiRoutes, {
      db,
      entitlements: service,
      isEnabled: async () => (await remoteConfigService.values())['ai.enabled'],
      gateway: ai ?? createAiGateway(config.ai ? providersFrom(config.ai) : []),
      features: aiFeatures ?? AI_FEATURES,
      burst: aiBurst
    })
    await app.register(adminRoutes, { db })
    await app.register(adminInsightRoutes, { db })
    await app.register(adminUserRoutes, { db, entitlements: service })
    await app.register(adminEntitlementRoutes, { db, entitlements: service })
    await app.register(syncRoutes, { db, entitlements: syncEntitlements ?? service, devices: service, live })
    await app.register(desktopSignInRoutes, { auth, db, config })
    await app.register(calendarRoutes, { db, config })
  }

  return app
}

export type App = Awaited<ReturnType<typeof buildApp>>

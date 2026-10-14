import { apiErrorSchema } from '@ekagram/contract'
import swagger from '@fastify/swagger'
import scalar from '@scalar/fastify-api-reference'
import type { FastifyInstance } from 'fastify'
import { jsonSchemaTransform, jsonSchemaTransformObject } from 'fastify-type-provider-zod'
import { sessionCookieName } from './auth/auth'
import type { Config } from './config'

/** Security requirement for routes that need a signed-in user: a session cookie or a bearer token. */
export const SIGNED_IN: Record<string, string[]>[] = [{ bearerAuth: [] }, { sessionCookie: [] }]

interface RouteDoc {
  operationId: string
  summary: string
  tag: string
  signedIn: boolean
}

/**
 * Documentation for every public route, keyed by "METHOD /url". operationIds become method names in
 * generated clients (web, Android), so they are chosen deliberately and must not change casually.
 * A test fails if a route in the spec has no entry here.
 */
export const ROUTE_DOCS: Record<string, RouteDoc> = {
  'GET /healthz': { operationId: 'getHealth', summary: 'Liveness probe', tag: 'health', signedIn: false },
  'GET /readyz': {
    operationId: 'getReadiness',
    summary: 'Readiness probe (dependencies reachable)',
    tag: 'health',
    signedIn: false
  },
  'GET /me': { operationId: 'getMe', summary: 'The signed-in account', tag: 'account', signedIn: true },
  'GET /desktop-sign-in/providers': {
    operationId: 'getDesktopSignInProviders',
    summary: 'Which browser sign-in providers (Google) the server offers, to the desktop and web apps',
    tag: 'account',
    signedIn: false
  },
  'POST /desktop-sign-in/exchange': {
    operationId: 'exchangeDesktopSignInCode',
    summary: 'Trade a one-time code from a browser sign-in for a session token',
    tag: 'account',
    signedIn: false
  },
  'GET /ai/status': {
    operationId: 'getAiStatus',
    summary: 'Whether AI is available, and which provider and model answer',
    tag: 'ai',
    signedIn: true
  },
  'POST /ai/consent': {
    operationId: 'giveAiConsent',
    summary: 'Agree to how AI uses your content (the current consent version, for the services in the status)',
    tag: 'ai',
    signedIn: true
  },
  'DELETE /ai/consent': {
    operationId: 'withdrawAiConsent',
    summary: 'Withdraw consent: AI stops for the account until it agrees again',
    tag: 'ai',
    signedIn: true
  },
  'GET /ai/chats/:kind/:id': {
    operationId: 'getAiChat',
    summary: 'The "Ask doubts" conversation about a task or note, oldest first',
    tag: 'ai',
    signedIn: true
  },
  'DELETE /ai/chats/:kind/:id': {
    operationId: 'clearAiChat',
    summary: 'Delete the conversation about a task or note',
    tag: 'ai',
    signedIn: true
  },
  'DELETE /ai/chats': {
    operationId: 'clearAllAiChats',
    summary: 'Delete every conversation the account has, including those about deleted tasks and notes',
    tag: 'ai',
    signedIn: true
  },
  'POST /ai/:feature': {
    operationId: 'runAiFeature',
    summary: 'Run an AI feature; the answer streams as Server-Sent Events (delta or result, then done or error)',
    tag: 'ai',
    signedIn: true
  },
  'GET /calendar/google': {
    operationId: 'getCalendarConnection',
    summary: 'The account’s Google Calendar connection and how its sync is going',
    tag: 'calendar',
    signedIn: true
  },
  'POST /calendar/google/connect': {
    operationId: 'startCalendarConnection',
    summary: 'Start connecting Google Calendar: returns Google’s consent page to open',
    tag: 'calendar',
    signedIn: true
  },
  'POST /calendar/google/finish': {
    operationId: 'finishCalendarConnection',
    summary: 'Finish connecting Google Calendar with what Google’s consent handed back',
    tag: 'calendar',
    signedIn: true
  },
  'POST /calendar/google/sync': {
    operationId: 'syncCalendarNow',
    summary: 'Sync with Google Calendar soon (within a minute)',
    tag: 'calendar',
    signedIn: true
  },
  'DELETE /calendar/google': {
    operationId: 'disconnectCalendar',
    summary: 'Disconnect Google Calendar, deleting and revoking its tokens',
    tag: 'calendar',
    signedIn: true
  },
  'GET /me/export': {
    operationId: 'exportAccountData',
    summary: 'Export all of the account’s data as JSON',
    tag: 'account',
    signedIn: true
  },
  'GET /me/sessions': {
    operationId: 'listDeviceSessions',
    summary: 'Devices signed in to the account',
    tag: 'account',
    signedIn: true
  },
  'DELETE /me/sessions/:id': {
    operationId: 'revokeDeviceSession',
    summary: 'Sign a device out',
    tag: 'account',
    signedIn: true
  },
  'POST /me/deletion': {
    operationId: 'requestAccountDeletion',
    summary: 'Schedule the account for deletion (after a grace period)',
    tag: 'account',
    signedIn: true
  },
  'DELETE /me/deletion': {
    operationId: 'cancelAccountDeletion',
    summary: 'Cancel a scheduled account deletion',
    tag: 'account',
    signedIn: true
  },
  'GET /me/entitlements': {
    operationId: 'getEntitlements',
    summary: "The account's plan, its limits and current use",
    tag: 'account',
    signedIn: true
  },
  'GET /admin/me': {
    operationId: 'adminMe',
    summary: 'The signed-in admin, and until when sensitive changes need no password',
    tag: 'admin',
    signedIn: true
  },
  'POST /admin/step-up': {
    operationId: 'adminStepUp',
    summary: 'Confirms the admin’s password for sensitive changes (10 minutes)',
    tag: 'admin',
    signedIn: true
  },
  'GET /admin/users': {
    operationId: 'adminSearchUsers',
    summary: 'Accounts by email, name or id, newest first',
    tag: 'admin',
    signedIn: true
  },
  'GET /admin/users/:id': {
    operationId: 'adminGetUser',
    summary: 'One account: plan, usage, sign-ins and recent admin actions',
    tag: 'admin',
    signedIn: true
  },
  'POST /admin/users/:id/suspend': {
    operationId: 'adminSuspendUser',
    summary: 'Suspends an account: no sign-in, and every device signed out (step-up)',
    tag: 'admin',
    signedIn: true
  },
  'POST /admin/users/:id/restore': {
    operationId: 'adminRestoreUser',
    summary: 'Lifts a suspension (step-up)',
    tag: 'admin',
    signedIn: true
  },
  'POST /admin/users/:id/sign-out': {
    operationId: 'adminSignOutUser',
    summary: 'Signs an account out everywhere (step-up)',
    tag: 'admin',
    signedIn: true
  },
  'POST /admin/users/:id/deletion': {
    operationId: 'adminScheduleUserDeletion',
    summary: 'Schedules an account’s erasure after the grace period (GDPR, step-up)',
    tag: 'admin',
    signedIn: true
  },
  'GET /announcements': {
    operationId: 'listAnnouncements',
    summary: 'The announcements meant for this app and account now (signed out counts as Free)',
    tag: 'announcements',
    signedIn: false
  },
  'GET /admin/announcements': {
    operationId: 'adminListAnnouncements',
    summary: 'Every announcement, newest first',
    tag: 'admin',
    signedIn: true
  },
  'POST /admin/announcements': {
    operationId: 'adminCreateAnnouncement',
    summary: 'Writes an announcement (step-up)',
    tag: 'admin',
    signedIn: true
  },
  'PUT /admin/announcements/:id': {
    operationId: 'adminUpdateAnnouncement',
    summary: 'Changes an announcement, publishing included (step-up)',
    tag: 'admin',
    signedIn: true
  },
  'DELETE /admin/announcements/:id': {
    operationId: 'adminDeleteAnnouncement',
    summary: 'Deletes an announcement (step-up)',
    tag: 'admin',
    signedIn: true
  },
  'GET /catalog': {
    operationId: 'listCatalog',
    summary: 'The published sounds, chimes and timer themes (with an ETag)',
    tag: 'catalog',
    signedIn: false
  },
  'GET /catalog/:id/asset': {
    operationId: 'getCatalogAsset',
    summary: 'A short-lived link to an item’s file (a Pro item needs a Pro account)',
    tag: 'catalog',
    signedIn: false
  },
  'GET /catalog/:id/image': {
    operationId: 'getCatalogImage',
    summary: 'A short-lived link to a sound’s picture (anyone, Pro or not)',
    tag: 'catalog',
    signedIn: false
  },
  'GET /catalog/:id/preview': {
    operationId: 'getCatalogPreview',
    summary: 'A short-lived link to a sound’s short preview (anyone, Pro or not)',
    tag: 'catalog',
    signedIn: false
  },
  'GET /admin/catalog': {
    operationId: 'adminListCatalog',
    summary: 'Every catalog item, drafts included',
    tag: 'admin',
    signedIn: true
  },
  'POST /admin/catalog': {
    operationId: 'adminCreateCatalogItem',
    summary: 'Adds a catalog item, as a draft (step-up)',
    tag: 'admin',
    signedIn: true
  },
  'PUT /admin/catalog/:id': {
    operationId: 'adminUpdateCatalogItem',
    summary: 'Changes an item’s name, category, tier or order (step-up)',
    tag: 'admin',
    signedIn: true
  },
  'PUT /admin/catalog/:id/published': {
    operationId: 'adminPublishCatalogItem',
    summary: 'Publishes or unpublishes an item (step-up; publishing needs its file)',
    tag: 'admin',
    signedIn: true
  },
  'POST /admin/catalog/:id/uploads': {
    operationId: 'adminStartCatalogUpload',
    summary: 'A presigned upload for an item’s file or a sound’s picture, after checking its type and size (step-up)',
    tag: 'admin',
    signedIn: true
  },
  'POST /admin/catalog/:id/uploads/:uploadId/complete': {
    operationId: 'adminCompleteCatalogUpload',
    summary: 'The file has been uploaded: checks it arrived as announced and queues it for processing',
    tag: 'admin',
    signedIn: true
  },
  'GET /admin/catalog/:id/file': {
    operationId: 'adminCatalogFileLink',
    summary: 'A short-lived link to an item’s file, published or not (for previews)',
    tag: 'admin',
    signedIn: true
  },
  'GET /admin/catalog/:id/image': {
    operationId: 'adminCatalogImageLink',
    summary: 'A short-lived link to a sound’s picture, published or not',
    tag: 'admin',
    signedIn: true
  },
  'PUT /admin/catalog/order': {
    operationId: 'adminOrderCatalog',
    summary: 'Puts items in this order (step-up)',
    tag: 'admin',
    signedIn: true
  },
  'DELETE /admin/catalog/:id': {
    operationId: 'adminDeleteCatalogItem',
    summary: 'Deletes an unpublished item (step-up)',
    tag: 'admin',
    signedIn: true
  },
  'GET /config': {
    operationId: 'getRemoteConfig',
    summary: 'The remote config every app follows (public, cached 5 minutes)',
    tag: 'config',
    signedIn: false
  },
  'GET /admin/config': {
    operationId: 'adminListConfig',
    summary: 'Every remote config key with its value, default and last change',
    tag: 'admin',
    signedIn: true
  },
  'PUT /admin/config/:key': {
    operationId: 'adminSetConfig',
    summary: 'Sets a remote config key (step-up)',
    tag: 'admin',
    signedIn: true
  },
  'DELETE /admin/config/:key': {
    operationId: 'adminResetConfig',
    summary: 'Returns a remote config key to its default (step-up)',
    tag: 'admin',
    signedIn: true
  },
  'GET /admin/audit': {
    operationId: 'adminListAudit',
    summary: 'The audit log: every admin action, newest first (read-only)',
    tag: 'admin',
    signedIn: true
  },
  'GET /admin/analytics': {
    operationId: 'adminAnalytics',
    summary: 'Usage counts by day for a date range (aggregates only)',
    tag: 'admin',
    signedIn: true
  },
  'GET /admin/plans': {
    operationId: 'adminListPlanLimits',
    summary: "Every limit with each plan's value and default",
    tag: 'admin',
    signedIn: true
  },
  'PATCH /admin/plans/:plan/limits': {
    operationId: 'adminUpdatePlanLimits',
    summary: "Change some of a plan's limits",
    tag: 'admin',
    signedIn: true
  },
  'GET /admin/users/:id/entitlements': {
    operationId: 'adminGetUserEntitlements',
    summary: "An account's plan, limits and use",
    tag: 'admin',
    signedIn: true
  },
  'PUT /admin/users/:id/entitlement': {
    operationId: 'adminGrantPro',
    summary: 'Give an account Pro without payment',
    tag: 'admin',
    signedIn: true
  },
  'DELETE /admin/users/:id/entitlement': {
    operationId: 'adminRevokePro',
    summary: 'End Pro given without payment',
    tag: 'admin',
    signedIn: true
  },
  'PUT /admin/users/:id/limits/:key': {
    operationId: 'adminSetLimitOverride',
    summary: 'Set one limit for one account',
    tag: 'admin',
    signedIn: true
  },
  'DELETE /admin/users/:id/limits/:key': {
    operationId: 'adminRemoveLimitOverride',
    summary: "Return one account's limit to its plan's",
    tag: 'admin',
    signedIn: true
  },
  'GET /events': { operationId: 'listEvents', summary: 'List calendar events', tag: 'events', signedIn: true },
  'GET /events/:id': { operationId: 'getEvent', summary: 'Get a calendar event', tag: 'events', signedIn: true },
  'POST /events': {
    operationId: 'createEvent',
    summary: 'Create a calendar event (idempotent with a client id)',
    tag: 'events',
    signedIn: true
  },
  'PATCH /events/:id': {
    operationId: 'updateEvent',
    summary: 'Change a calendar event',
    tag: 'events',
    signedIn: true
  },
  'DELETE /events/:id': {
    operationId: 'deleteEvent',
    summary: 'Delete a calendar event (a series with its overrides)',
    tag: 'events',
    signedIn: true
  },
  'GET /notes': { operationId: 'listNotes', summary: 'List notes', tag: 'notes', signedIn: true },
  'GET /notes/:id': { operationId: 'getNote', summary: 'Get a note', tag: 'notes', signedIn: true },
  'POST /notes': {
    operationId: 'createNote',
    summary: 'Create a note (idempotent with a client id)',
    tag: 'notes',
    signedIn: true
  },
  'PATCH /notes/:id': { operationId: 'updateNote', summary: 'Change a note', tag: 'notes', signedIn: true },
  'DELETE /notes/:id': { operationId: 'deleteNote', summary: 'Delete a note', tag: 'notes', signedIn: true },
  'GET /tasks': { operationId: 'listTasks', summary: 'List tasks', tag: 'tasks', signedIn: true },
  'GET /tasks/:id': { operationId: 'getTask', summary: 'Get a task', tag: 'tasks', signedIn: true },
  'POST /tasks': {
    operationId: 'createTask',
    summary: 'Create a task (idempotent with a client id)',
    tag: 'tasks',
    signedIn: true
  },
  'PATCH /tasks/:id': { operationId: 'updateTask', summary: 'Update a task', tag: 'tasks', signedIn: true },
  'DELETE /tasks/:id': {
    operationId: 'deleteTask',
    summary: 'Delete a task (restorable)',
    tag: 'tasks',
    signedIn: true
  },
  'POST /tasks/:id/restore': {
    operationId: 'restoreTask',
    summary: 'Restore a deleted task',
    tag: 'tasks',
    signedIn: true
  },
  'POST /tasks/:id/complete-recurring': {
    operationId: 'completeRecurringTask',
    summary: 'Complete a recurring task and create its next occurrence',
    tag: 'tasks',
    signedIn: true
  },
  'GET /projects': { operationId: 'listProjects', summary: 'List projects', tag: 'projects', signedIn: true },
  'POST /projects': { operationId: 'createProject', summary: 'Create a project', tag: 'projects', signedIn: true },
  'DELETE /projects/:id': {
    operationId: 'deleteProject',
    summary: 'Delete a project and unlink its tasks',
    tag: 'projects',
    signedIn: true
  },
  'GET /filters': { operationId: 'listSavedFilters', summary: 'List saved filters', tag: 'filters', signedIn: true },
  'POST /filters': {
    operationId: 'createSavedFilter',
    summary: 'Create a saved filter',
    tag: 'filters',
    signedIn: true
  },
  'DELETE /filters/:id': {
    operationId: 'deleteSavedFilter',
    summary: 'Delete a saved filter',
    tag: 'filters',
    signedIn: true
  },
  'GET /sessions': {
    operationId: 'listFocusSessions',
    summary: 'List focus sessions',
    tag: 'sessions',
    signedIn: true
  },
  'POST /sessions': {
    operationId: 'createFocusSession',
    summary: 'Record a focus session',
    tag: 'sessions',
    signedIn: true
  },
  'GET /settings': { operationId: 'getSettings', summary: 'Get settings', tag: 'settings', signedIn: true },
  'PATCH /settings': {
    operationId: 'updateSettings',
    summary: 'Change some settings',
    tag: 'settings',
    signedIn: true
  },
  'POST /sync/push': {
    operationId: 'syncPush',
    summary: 'Apply a batch of changes (last write wins, idempotent)',
    tag: 'sync',
    signedIn: true
  },
  'GET /sync/pull': {
    operationId: 'syncPull',
    summary: 'Changes since a cursor, in order',
    tag: 'sync',
    signedIn: true
  },
  'GET /sync/events': {
    operationId: 'syncEvents',
    summary: 'Live notices that the account changed (Server-Sent Events: ready, changed, reconnect)',
    tag: 'sync',
    signedIn: true
  }
}

/** Where the interactive API reference is served. */
const DOCS_PREFIX = '/docs'

/** Adds each route's documentation and the shared error responses as routes are registered. */
function documentRoutes(app: FastifyInstance) {
  app.addHook('onRoute', (route) => {
    if (route.schema?.hide || route.url === DOCS_PREFIX || route.url.startsWith(`${DOCS_PREFIX}/`)) return
    // Fastify adds a HEAD twin for every GET; keep it working but out of the spec.
    if (route.method === 'HEAD') {
      route.schema = { ...route.schema, hide: true }
      return
    }
    const doc = typeof route.method === 'string' ? ROUTE_DOCS[`${route.method} ${route.url}`] : undefined
    route.schema = {
      ...route.schema,
      ...(doc
        ? {
            operationId: doc.operationId,
            summary: doc.summary,
            tags: [doc.tag],
            // An empty list says explicitly that no authentication is needed.
            security: doc.signedIn ? SIGNED_IN : []
          }
        : {}),
      response: { '4xx': apiErrorSchema, '5xx': apiErrorSchema, ...(route.schema?.response as object | undefined) }
    }
  })
}

/**
 * Builds the OpenAPI 3.1 document from the routes' zod schemas (the same ones used for validation,
 * so the spec can't drift from the behaviour) and, when enabled, serves the interactive reference at
 * /docs. Must be registered before the routes.
 */
export async function registerOpenApi(app: FastifyInstance, config: Pick<Config, 'docsEnabled' | 'publicUrl'>) {
  documentRoutes(app)
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Ekagram API',
        version: '1.0.0',
        description:
          'Accounts, tasks, projects, focus sessions, saved filters and settings for the Ekagram apps. ' +
          'Every non-2xx response uses the error envelope `{ error: { code, message, details?, requestId } }`. ' +
          'Account endpoints (sign-up, sign-in, sessions, password reset) are served by Better Auth under `/auth`.',
        license: { name: 'MIT', identifier: 'MIT' }
      },
      // Relative, so the spec works wherever it's served; clients pass their base URL at runtime.
      // A variable, not a fixed URL: clients point it at their API (which may sit under a path prefix,
      // e.g. https://host/api); it defaults to this server's PUBLIC_URL.
      servers: [
        {
          url: '{apiBaseUrl}',
          description: 'The Ekagram API',
          variables: {
            apiBaseUrl: {
              default: config.publicUrl,
              description: 'Where the API is served, including any path prefix'
            }
          }
        }
      ],
      tags: [
        { name: 'account', description: 'The signed-in account' },
        { name: 'tasks', description: 'Tasks, including recurring ones' },
        { name: 'projects', description: 'Projects that group tasks' },
        { name: 'filters', description: 'Saved tag filters' },
        { name: 'notes', description: 'Notes and sticky notes' },
        { name: 'events', description: 'Calendar events' },
        { name: 'calendar', description: 'Google Calendar sync' },
        { name: 'ai', description: 'AI features, streamed (Server-Sent Events)' },
        { name: 'sessions', description: 'Completed focus (work) sessions' },
        { name: 'settings', description: 'Timer and sound preferences' },
        {
          name: 'sync',
          description: 'Offline-first sync: push local changes, pull changes from other devices (ADR 0004)'
        },
        { name: 'announcements', description: 'News and maintenance notices for the apps (#160)' },
        { name: 'catalog', description: 'Sounds, chimes and timer themes the team publishes (#154)' },
        { name: 'config', description: 'Remote config every app follows: flags and minimum versions (#159)' },
        { name: 'admin', description: 'Administration (admin accounts only): plans and limits' },
        { name: 'health', description: 'Liveness and readiness probes' }
      ],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            description: 'Desktop and Android: the token from the `set-auth-token` header of POST /auth/sign-in/email.'
          },
          sessionCookie: {
            type: 'apiKey',
            in: 'cookie',
            // Over https Better Auth names it __Secure-better-auth.session_token.
            name: sessionCookieName(config),
            description: 'Web and admin: the HTTP-only session cookie set when signing in.'
          }
        }
      }
    },
    transform: jsonSchemaTransform,
    transformObject: jsonSchemaTransformObject
  })

  if (config.docsEnabled) {
    await app.register(async (docs) => {
      // The reference page runs scripts and styles, so it keeps every security header but the CSP.
      // (Set in config directly: helmet has already seen the route by the time this hook runs.)
      docs.addHook('onRoute', (route) => {
        route.config = { ...route.config, helmet: { contentSecurityPolicy: false } } as typeof route.config
      })
      await docs.register(scalar, { routePrefix: DOCS_PREFIX })
    })
  }
}

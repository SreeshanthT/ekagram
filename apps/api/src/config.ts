import { hkdfSync } from 'node:crypto'
import { isIP } from 'node:net'
import { z } from 'zod'
import { ANTHROPIC, OPENAI_COMPATIBLE_PRESETS, PROVIDER_IDS, isProviderId, type ProviderId } from './ai/presets'

const isLoopback = (value: string) => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(value).hostname)

type TrustProxy = boolean | number | string[]

const PROXY_KEYWORDS = new Set(['loopback', 'linklocal', 'uniquelocal'])
/** An IP, an IP/prefix, or one of proxy-addr's named ranges. */
function isTrustedProxyEntry(entry: string): boolean {
  if (PROXY_KEYWORDS.has(entry)) return true
  const [address, prefix, ...rest] = entry.split('/')
  const version = isIP(address)
  if (version === 0 || rest.length > 0) return false
  return prefix === undefined || (/^\d+$/.test(prefix) && Number(prefix) <= (version === 4 ? 32 : 128))
}

/** scheme://host[:port] exactly, with nothing after it; no wildcards. */
const isOrigin = (value: string) => !value.includes('*') && URL.canParse(value) && new URL(value).origin === value

/** An optional setting; empty (`NAME=` in an .env file, or a compose default) counts as unset. */
const optionalSetting = z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).optional())

const url = (protocols: RegExp, what: string) =>
  z.url({ protocol: protocols, error: (issue) => (issue.input === undefined ? 'is required' : `must be ${what}`) })

// Defaults to production so a deployment that forgets to set it gets the safe behaviour (JSON logs, no
// dev-only tooling). Local development opts in through .env (see .env.example).
const nodeEnv = z.enum(['development', 'test', 'production']).default('production')
/** Postgres connection string, e.g. postgres://user:pass@host:5432/db. Required. */
const databaseUrl = () => url(/^postgres(ql)?$/, 'a postgres:// or postgresql:// URL')

/** Object storage settings (#154), on their own so tooling (storage:setup) reads only these. */
const storageShape = {
  /** Object storage for the content catalog (#154): any S3-compatible service. In production
   *  Cloudflare R2 (https://<account>.r2.cloudflarestorage.com); the dev stack's is
   *  http://localhost:8333. All four, or none (the catalog then lists items but can't serve files). */
  STORAGE_ENDPOINT: url(/^https?$/, 'an http(s) URL').optional(),
  STORAGE_BUCKET: optionalSetting,
  STORAGE_ACCESS_KEY_ID: optionalSetting,
  STORAGE_SECRET_ACCESS_KEY: optionalSetting,
  /** Where apps reach the storage, for the download links they're given, if not STORAGE_ENDPOINT
   *  (the dev stack's API reaches it as http://s3:8333, a browser as http://localhost:8333). */
  STORAGE_PUBLIC_ENDPOINT: url(/^https?$/, 'an http(s) URL').optional(),
  /** The bucket's region; R2 takes `auto`. */
  STORAGE_REGION: z.string().min(1).default('auto')
}

const envSchema = z
  .object({
    NODE_ENV: nodeEnv,
    HOST: z.string().min(1).default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    DATABASE_URL: databaseUrl(),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    /** Which proxies' X-Forwarded-* headers to believe (the client IP drives rate limits):
     *  - `false`: none, the socket address is the client (direct exposure)
     *  - a hop count, e.g. `1`: the N nearest proxies (one ingress controller or platform edge)
     *  - addresses/CIDRs, comma-separated, or `loopback`, `linklocal`, `uniquelocal`: only those
     *  - `true`: every hop. Only safe when the proxy overwrites X-Forwarded-For; a proxy that appends
     *    to it lets clients choose their own IP. */
    TRUST_PROXY: z
      .string()
      .default('false')
      .transform((v, ctx): TrustProxy => {
        if (v === 'true' || v === 'false') return v === 'true'
        if (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 10) return Number(v)
        const entries = v.split(',').map((e) => e.trim())
        if (entries.every(isTrustedProxyEntry)) return entries
        ctx.addIssue({ code: 'custom', message: 'must be true, false, a hop count (1-10) or addresses/CIDRs' })
        return z.NEVER
      }),

    /** Where clients reach this API, including any path prefix; used for links in emails and OAuth
     *  callback URLs. Required (and https) in production; defaults to http://localhost:3000 elsewhere. */
    PUBLIC_URL: url(/^https?$/, 'an http(s) URL').optional(),
    /** Where people open the web app, for links in emails that aren't about signing in (event
     *  reminders). Optional: without it those emails carry no link. */
    APP_URL: url(/^https?$/, 'an http(s) URL').optional(),
    /** Signs sessions and tokens. At least 32 random characters, e.g. `openssl rand -base64 32`. */
    BETTER_AUTH_SECRET: z
      .string({ error: 'is required' })
      .min(32, 'must be at least 32 characters (use `openssl rand -base64 32`)'),
    /** Browser origins allowed to call the API with cookies (web app, admin), comma-separated, e.g.
     *  https://app.ekagram.app,https://admin.ekagram.app. Each environment lists its own. */
    TRUSTED_ORIGINS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((o) => o.trim())
          .filter(Boolean)
      )
      .pipe(
        z.array(
          z
            .string()
            .refine(isOrigin, { error: (issue) => `"${issue.input}" is not an origin like https://app.example.com` })
        )
      ),

    /** Outgoing mail. Local default is Mailpit from `npm run infra:up`; in production e.g. Resend's
     *  SMTP relay: smtps://resend:<api-key>@smtp.resend.com:465. */
    SMTP_URL: url(/^smtps?$/, 'an smtp:// or smtps:// URL').optional(),
    MAIL_FROM: z.string().min(3).default('Ekagram <no-reply@ekagram.local>'),

    /** Serve the interactive API reference at /docs. Defaults to on, except in production. */
    DOCS_ENABLED: z.enum(['true', 'false']).optional(),
    /** Real-time sync (#245): GET /sync/events. On unless set to false; off, devices keep polling. */
    SYNC_LIVE: z.enum(['true', 'false']).default('true'),

    /** Google sign-in and Google Calendar sync; enabled only when both are set. */
    GOOGLE_CLIENT_ID: optionalSetting,
    GOOGLE_CLIENT_SECRET: optionalSetting,
    /** Encrypts the Google Calendar tokens stored for each account (#146): 32 random bytes, base64
     *  (`openssl rand -base64 32`). Optional: without it a key is derived from BETTER_AUTH_SECRET, so
     *  changing that secret means everyone connects their calendar again. */
    CALENDAR_TOKEN_KEY: optionalSetting.refine((v) => v === undefined || Buffer.from(v, 'base64').length === 32, {
      error: 'must be 32 bytes, base64 (use `openssl rand -base64 32`)'
    }),
    /** Development and tests only: a stand-in for Google's OAuth and Calendar endpoints, serving
     *  /o/oauth2/v2/auth, /token, /revoke and /calendar/v3 under this URL. */
    GOOGLE_ENDPOINTS_URL: url(/^https?$/, 'an http(s) URL').optional(),

    /** The AI provider (#147): ollama (local, the development default), groq, gemini, openrouter,
     *  cerebras, anthropic - or off. Required in production. */
    AI_PROVIDER: optionalSetting,
    /** The model, if not the provider's default (e.g. qwen2.5:7b for Ollama). */
    AI_MODEL: optionalSetting,
    /** The provider's address, if not its usual one (Ollama from inside Docker:
     *  http://host.docker.internal:11434/v1). */
    AI_BASE_URL: url(/^https?$/, 'an http(s) URL').optional(),
    /** Where Ollama listens, whenever it's used (first or as a fallback); the dev stack points it at
     *  the host: http://host.docker.internal:11434/v1. */
    OLLAMA_URL: url(/^https?$/, 'an http(s) URL').optional(),
    /** Providers to try in turn when the first is busy or unreachable, comma-separated. */
    AI_FALLBACK: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean)
      ),
    ...storageShape,

    /** ffmpeg and ffprobe for catalog uploads (#155), if not on the PATH (the API image has both). */
    FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
    FFPROBE_PATH: z.string().min(1).default('ffprobe'),

    GROQ_API_KEY: optionalSetting,
    GEMINI_API_KEY: optionalSetting,
    OPENROUTER_API_KEY: optionalSetting,
    CEREBRAS_API_KEY: optionalSetting,
    ANTHROPIC_API_KEY: optionalSetting
  })
  .superRefine((e, ctx) => {
    if (!!e.GOOGLE_CLIENT_ID !== !!e.GOOGLE_CLIENT_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['GOOGLE_CLIENT_ID'],
        message: 'set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither'
      })
    }
    // AI: a known provider (and the key it needs), named explicitly in production.
    const aiProvider = e.AI_PROVIDER ?? defaultAiProvider(e.NODE_ENV)
    if (aiProvider === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_PROVIDER'],
        message: `is required in production (${PROVIDER_IDS.join(', ')}, or off)`
      })
    }
    for (const [i, id] of [aiProvider, ...e.AI_FALLBACK].entries()) {
      if (id === null || (i === 0 && id === 'off')) continue
      const path = [i === 0 ? 'AI_PROVIDER' : 'AI_FALLBACK']
      if (!isProviderId(id)) {
        ctx.addIssue({
          code: 'custom',
          path,
          message: `"${id}" is not one of ${PROVIDER_IDS.join(', ')}${i === 0 ? ', off' : ''}`
        })
        continue
      }
      const keyVariable = keyVariableOf(id)
      if (keyVariable && !e[keyVariable as keyof typeof e]) {
        ctx.addIssue({ code: 'custom', path: [keyVariable], message: `is required for the ${id} AI provider` })
      }
    }
    storageIssues(e, ctx)
    if (e.NODE_ENV === 'production' && e.GOOGLE_ENDPOINTS_URL) {
      ctx.addIssue({ code: 'custom', path: ['GOOGLE_ENDPOINTS_URL'], message: 'is for development and tests only' })
    }
    if (e.NODE_ENV === 'production' && !e.SMTP_URL) {
      ctx.addIssue({ code: 'custom', path: ['SMTP_URL'], message: 'is required in production' })
    }
    // Without it every emailed link (verification is required to sign in) and the Google callback
    // would point at localhost, and session cookies would lose the Secure flag.
    if (e.NODE_ENV === 'production') {
      if (!e.PUBLIC_URL) {
        ctx.addIssue({ code: 'custom', path: ['PUBLIC_URL'], message: 'is required in production' })
      } else if (!e.PUBLIC_URL.startsWith('https://') && !isLoopback(e.PUBLIC_URL)) {
        // Loopback is exempt so the production image can still be run locally over plain http.
        ctx.addIssue({ code: 'custom', path: ['PUBLIC_URL'], message: 'must use https in production' })
      }
      // No loopback exemption here (unlike PUBLIC_URL): trusting http://localhost in production would
      // hand cookie sessions and Better Auth redirects to whatever runs on the user's machine.
      for (const origin of e.TRUSTED_ORIGINS) {
        if (!origin.startsWith('https://')) {
          ctx.addIssue({
            code: 'custom',
            path: ['TRUSTED_ORIGINS'],
            message: `"${origin}" must use https in production`
          })
        }
      }
    }
  })

export interface Config {
  env: 'development' | 'test' | 'production'
  host: string
  port: number
  databaseUrl: string
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent'
  trustProxy: TrustProxy
  publicUrl: string
  /** The web app, for links in reminder emails; null if not configured. */
  appUrl: string | null
  authSecret: string
  trustedOrigins: string[]
  smtpUrl: string
  mailFrom: string
  google: { clientId: string; clientSecret: string } | null
  /** Google's OAuth and Calendar endpoints (a stand-in's, in tests). */
  googleEndpoints: GoogleEndpoints
  /** Encrypts stored Google Calendar tokens (AES-256-GCM). */
  calendarTokenKey: Buffer
  /** The AI provider and its fallbacks, in order; null when AI is off. Keys stay server-side. */
  ai: AiConfig | null
  docsEnabled: boolean
  syncLive: boolean
  /** Object storage for catalog files (#154); null when not configured. */
  storage: StorageConfig | null
  /** The commands catalog uploads are processed with (#155). */
  ffmpegPath: string
  ffprobePath: string
}

export interface StorageConfig {
  endpoint: string
  /** Where apps reach it (the host in download links). */
  publicEndpoint: string
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
}

export interface GoogleEndpoints {
  auth: string
  token: string
  revoke: string
  calendar: string
}

const GOOGLE_ENDPOINTS: GoogleEndpoints = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  calendar: 'https://www.googleapis.com/calendar/v3'
}

function googleEndpoints(base: string | undefined): GoogleEndpoints {
  if (!base) return GOOGLE_ENDPOINTS
  const root = base.replace(/\/+$/, '')
  return {
    auth: `${root}/o/oauth2/v2/auth`,
    token: `${root}/token`,
    revoke: `${root}/revoke`,
    calendar: `${root}/calendar/v3`
  }
}

export interface AiProviderConfig {
  id: ProviderId
  model: string
  /** null for anthropic's own address. */
  baseUrl: string | null
  apiKey: string | null
}

export type AiConfig = [AiProviderConfig, ...AiProviderConfig[]]

/** Development uses Ollama on this machine; tests switch AI on themselves; production must choose. */
function defaultAiProvider(env: 'development' | 'test' | 'production'): string | null {
  return env === 'development' ? 'ollama' : env === 'test' ? 'off' : null
}

const keyVariableOf = (id: ProviderId) =>
  id === 'anthropic' ? ANTHROPIC.keyVariable : OPENAI_COMPATIBLE_PRESETS[id].keyVariable

function aiConfig(e: z.infer<typeof envSchema>): AiConfig | null {
  const primary = e.AI_PROVIDER ?? defaultAiProvider(e.NODE_ENV)
  if (!primary || primary === 'off') return null
  const provider = (id: ProviderId, first: boolean): AiProviderConfig => {
    const keyVariable = keyVariableOf(id)
    const apiKey = keyVariable ? ((e[keyVariable as keyof typeof e] as string | undefined) ?? null) : null
    const preset = id === 'anthropic' ? null : OPENAI_COMPATIBLE_PRESETS[id]
    const presetUrl = id === 'ollama' ? (e.OLLAMA_URL?.replace(/\/+$/, '') ?? preset?.baseUrl) : preset?.baseUrl
    return {
      id,
      model: (first ? e.AI_MODEL : undefined) ?? preset?.model ?? ANTHROPIC.model,
      baseUrl: (first ? e.AI_BASE_URL?.replace(/\/+$/, '') : undefined) ?? presetUrl ?? null,
      apiKey
    }
  }
  return [
    provider(primary as ProviderId, true),
    ...[...new Set(e.AI_FALLBACK)].filter((id) => id !== primary).map((id) => provider(id as ProviderId, false))
  ]
}

/** The calendar token key: the configured one, or one derived from the auth secret. */
function calendarTokenKey(configured: string | undefined, authSecret: string): Buffer {
  if (configured) return Buffer.from(configured, 'base64')
  return Buffer.from(hkdfSync('sha256', authSecret, 'ekagram', 'calendar-tokens', 32))
}

export class ConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid environment configuration:\n${issues.map((i) => `  - ${i}`).join('\n')}`)
    this.name = 'ConfigError'
  }
}

function parse<T extends z.ZodType>(schema: T, env: NodeJS.ProcessEnv): z.infer<T> {
  const parsed = schema.safeParse(env)
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`))
  }
  return parsed.data
}

type StorageEnv = z.infer<z.ZodObject<typeof storageShape>> & { NODE_ENV: Config['env'] }

/** All four storage settings, or none; and in production, download links over https. */
function storageIssues(e: StorageEnv, ctx: z.RefinementCtx) {
  const set = [e.STORAGE_ENDPOINT, e.STORAGE_BUCKET, e.STORAGE_ACCESS_KEY_ID, e.STORAGE_SECRET_ACCESS_KEY]
  // A public endpoint alone is a setup left half done, not "no storage".
  if ((set.some(Boolean) || e.STORAGE_PUBLIC_ENDPOINT) && !set.every(Boolean)) {
    ctx.addIssue({
      code: 'custom',
      path: ['STORAGE_ENDPOINT'],
      message:
        'set all of STORAGE_ENDPOINT, STORAGE_BUCKET, STORAGE_ACCESS_KEY_ID and STORAGE_SECRET_ACCESS_KEY, or none'
    })
  }
  // Apps get links to this address: in clear text their signatures could be read on the way (and
  // Android refuses clear text). The API's own STORAGE_ENDPOINT may be plain http inside a network.
  const forApps = e.STORAGE_PUBLIC_ENDPOINT ?? e.STORAGE_ENDPOINT
  if (e.NODE_ENV === 'production' && forApps && !forApps.startsWith('https://') && !isLoopback(forApps)) {
    ctx.addIssue({
      code: 'custom',
      path: [e.STORAGE_PUBLIC_ENDPOINT ? 'STORAGE_PUBLIC_ENDPOINT' : 'STORAGE_ENDPOINT'],
      message: 'must use https in production (apps download from it)'
    })
  }
}

function storageConfig(e: StorageEnv): StorageConfig | null {
  if (!e.STORAGE_ENDPOINT || !e.STORAGE_BUCKET || !e.STORAGE_ACCESS_KEY_ID || !e.STORAGE_SECRET_ACCESS_KEY) return null
  return {
    endpoint: e.STORAGE_ENDPOINT.replace(/\/+$/, ''),
    publicEndpoint: (e.STORAGE_PUBLIC_ENDPOINT ?? e.STORAGE_ENDPOINT).replace(/\/+$/, ''),
    region: e.STORAGE_REGION,
    bucket: e.STORAGE_BUCKET,
    accessKeyId: e.STORAGE_ACCESS_KEY_ID,
    secretAccessKey: e.STORAGE_SECRET_ACCESS_KEY
  }
}

/** Only what storage tooling needs: the environment and the object storage (null: none configured). */
export function loadStorageConfig(env: NodeJS.ProcessEnv = process.env): {
  env: Config['env']
  storage: StorageConfig | null
} {
  const e = parse(z.object({ NODE_ENV: nodeEnv, ...storageShape }).superRefine(storageIssues), env)
  return { env: e.NODE_ENV, storage: storageConfig(e) }
}

/** Only what database tooling (migrations, seeding) needs, so it runs without the server's secrets. */
export function loadDatabaseConfig(env: NodeJS.ProcessEnv = process.env): Pick<Config, 'env' | 'databaseUrl'> {
  const e = parse(z.object({ NODE_ENV: nodeEnv, DATABASE_URL: databaseUrl() }), env)
  return { env: e.NODE_ENV, databaseUrl: e.DATABASE_URL }
}

/** Reads and validates configuration from environment variables, failing fast with every problem listed. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const e = parse(envSchema, env)
  return {
    env: e.NODE_ENV,
    host: e.HOST,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    logLevel: e.LOG_LEVEL,
    trustProxy: e.TRUST_PROXY,
    publicUrl: (e.PUBLIC_URL ?? 'http://localhost:3000').replace(/\/+$/, ''),
    appUrl: e.APP_URL ? e.APP_URL.replace(/\/+$/, '') : null,
    authSecret: e.BETTER_AUTH_SECRET,
    trustedOrigins: e.TRUSTED_ORIGINS,
    smtpUrl: e.SMTP_URL ?? 'smtp://localhost:1025',
    mailFrom: e.MAIL_FROM,
    google:
      e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET
        ? { clientId: e.GOOGLE_CLIENT_ID, clientSecret: e.GOOGLE_CLIENT_SECRET }
        : null,
    googleEndpoints: googleEndpoints(e.GOOGLE_ENDPOINTS_URL),
    calendarTokenKey: calendarTokenKey(e.CALENDAR_TOKEN_KEY, e.BETTER_AUTH_SECRET),
    ai: aiConfig(e),
    docsEnabled: e.DOCS_ENABLED ? e.DOCS_ENABLED === 'true' : e.NODE_ENV !== 'production',
    syncLive: e.SYNC_LIVE === 'true',
    storage: storageConfig(e),
    ffmpegPath: e.FFMPEG_PATH,
    ffprobePath: e.FFPROBE_PATH
  }
}

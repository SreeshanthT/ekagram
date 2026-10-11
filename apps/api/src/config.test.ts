import { describe, expect, it } from 'vitest'
import { ConfigError, loadConfig, loadDatabaseConfig } from './config'

const DATABASE_URL = 'postgres://ekagram:ekagram@localhost:5432/ekagram'
const BETTER_AUTH_SECRET = 'test-secret-that-is-at-least-32-characters'
const required = { DATABASE_URL, BETTER_AUTH_SECRET }
/** Outside production nothing else is required, so each test sees only the issue it provokes. */
const base = { ...required, NODE_ENV: 'test' }
/** Production additionally requires an SMTP server. */
const production = {
  ...required,
  NODE_ENV: 'production',
  SMTP_URL: 'smtps://resend:key@smtp.resend.com:465',
  PUBLIC_URL: 'https://api.ekagram.app',
  AI_PROVIDER: 'off'
}

function issuesOf(env: NodeJS.ProcessEnv): string[] {
  try {
    loadConfig(env)
  } catch (err) {
    if (err instanceof ConfigError) return err.issues
    throw err
  }
  return []
}

describe('loadConfig', () => {
  it('applies safe production defaults around the required values', () => {
    expect(loadConfig(production)).toEqual({
      env: 'production',
      host: '0.0.0.0',
      port: 3000,
      databaseUrl: DATABASE_URL,
      logLevel: 'info',
      trustProxy: false,
      publicUrl: 'https://api.ekagram.app',
      appUrl: null,
      authSecret: BETTER_AUTH_SECRET,
      trustedOrigins: [],
      smtpUrl: 'smtps://resend:key@smtp.resend.com:465',
      mailFrom: 'Ekagram <no-reply@ekagram.local>',
      google: null,
      googleEndpoints: {
        auth: 'https://accounts.google.com/o/oauth2/v2/auth',
        token: 'https://oauth2.googleapis.com/token',
        revoke: 'https://oauth2.googleapis.com/revoke',
        calendar: 'https://www.googleapis.com/calendar/v3'
      },
      calendarTokenKey: expect.any(Buffer),
      ai: null,
      docsEnabled: false,
      syncLive: true,
      storage: null,
      ffmpegPath: 'ffmpeg',
      ffprobePath: 'ffprobe'
    })
  })

  it('parses values from the environment', () => {
    const config = loadConfig({
      ...production,
      PORT: '8080',
      LOG_LEVEL: 'warn',
      TRUST_PROXY: 'true',
      HOST: '127.0.0.1',
      DATABASE_URL: 'postgresql://u:p@db.internal:6543/app',
      PUBLIC_URL: 'https://api.ekagram.app/',
      APP_URL: 'https://app.ekagram.app/',
      TRUSTED_ORIGINS: 'https://app.ekagram.app, https://admin.ekagram.app',
      GOOGLE_CLIENT_ID: 'client-id',
      GOOGLE_CLIENT_SECRET: 'client-secret'
    })
    expect(config).toMatchObject({
      port: 8080,
      logLevel: 'warn',
      trustProxy: true,
      host: '127.0.0.1',
      databaseUrl: 'postgresql://u:p@db.internal:6543/app',
      publicUrl: 'https://api.ekagram.app',
      appUrl: 'https://app.ekagram.app',
      trustedOrigins: ['https://app.ekagram.app', 'https://admin.ekagram.app'],
      google: { clientId: 'client-id', clientSecret: 'client-secret' }
    })
  })

  it('requires an https PUBLIC_URL in production, defaulting to localhost elsewhere', () => {
    expect(issuesOf({ ...production, PUBLIC_URL: undefined })).toEqual(['PUBLIC_URL: is required in production'])
    expect(issuesOf({ ...production, PUBLIC_URL: 'http://api.ekagram.app' })).toEqual([
      'PUBLIC_URL: must use https in production'
    ])
    // Loopback may stay on http, so the production image can run locally.
    expect(loadConfig({ ...production, PUBLIC_URL: 'http://localhost:3000' }).publicUrl).toBe('http://localhost:3000')
    expect(loadConfig({ ...production, PUBLIC_URL: 'http://127.0.0.1:8080' }).publicUrl).toBe('http://127.0.0.1:8080')
    expect(loadConfig(base).publicUrl).toBe('http://localhost:3000')
    expect(loadConfig({ ...base, PUBLIC_URL: 'https://ekagram.app/api/' }).publicUrl).toBe('https://ekagram.app/api')
  })

  it('accepts only exact origins in TRUSTED_ORIGINS, and only https ones in production', () => {
    expect(issuesOf({ ...base, TRUSTED_ORIGINS: 'https://app.ekagram.app,http://localhost:5173' })).toEqual([])
    for (const bad of ['*', 'https://app.ekagram.app/', 'https://*.ekagram.app', 'app.ekagram.app']) {
      expect(issuesOf({ ...base, TRUSTED_ORIGINS: bad }), bad).toEqual([
        `TRUSTED_ORIGINS.0: "${bad}" is not an origin like https://app.example.com`
      ])
    }
    expect(issuesOf({ ...production, TRUSTED_ORIGINS: 'http://app.ekagram.app,http://localhost:5173' })).toEqual([
      'TRUSTED_ORIGINS: "http://app.ekagram.app" must use https in production',
      'TRUSTED_ORIGINS: "http://localhost:5173" must use https in production'
    ])
  })

  it('serves API docs by default except in production', () => {
    expect(loadConfig(base).docsEnabled).toBe(true)
    expect(loadConfig(production).docsEnabled).toBe(false)
    expect(loadConfig({ ...production, DOCS_ENABLED: 'true' }).docsEnabled).toBe(true)
  })

  it('streams real-time sync notices unless turned off', () => {
    expect(loadConfig(production).syncLive).toBe(true)
    expect(loadConfig({ ...production, SYNC_LIVE: 'false' }).syncLive).toBe(false)
  })

  it('defaults SMTP to the local Mailpit outside production', () => {
    expect(loadConfig({ ...required, NODE_ENV: 'development' }).smtpUrl).toBe('smtp://localhost:1025')
  })

  it('accepts TRUST_PROXY as a switch, a hop count or trusted addresses', () => {
    const trust = (TRUST_PROXY: string) => loadConfig({ ...base, TRUST_PROXY }).trustProxy
    expect(trust('false')).toBe(false)
    expect(trust('true')).toBe(true)
    expect(trust('1')).toBe(1)
    expect(trust('10.0.0.0/8, 192.168.1.7,fd00::/8,loopback')).toEqual([
      '10.0.0.0/8',
      '192.168.1.7',
      'fd00::/8',
      'loopback'
    ])
    for (const bad of ['0', '11', 'yes', '10.0.0.0/33', '300.1.1.1', '10.0.0.0/8,', 'example.com']) {
      expect(issuesOf({ ...base, TRUST_PROXY: bad }), bad).toEqual([
        'TRUST_PROXY: must be true, false, a hop count (1-10) or addresses/CIDRs'
      ])
    }
  })

  it('fails fast listing every invalid variable', () => {
    const issues = issuesOf({ ...base, PORT: 'eighty', LOG_LEVEL: 'loud', TRUST_PROXY: 'yes' })
    expect(issues).toHaveLength(3)
    for (const name of ['PORT', 'LOG_LEVEL', 'TRUST_PROXY']) {
      expect(issues.some((i) => i.startsWith(name))).toBe(true)
    }
  })

  it('rejects out-of-range ports', () => {
    expect(() => loadConfig({ ...required, PORT: '70000' })).toThrow(ConfigError)
  })

  it('requires a postgres DATABASE_URL', () => {
    expect(issuesOf({ BETTER_AUTH_SECRET })).toContain('DATABASE_URL: is required')
    expect(issuesOf({ ...base, DATABASE_URL: 'mysql://u:p@h/db' })).toEqual([
      'DATABASE_URL: must be a postgres:// or postgresql:// URL'
    ])
    expect(issuesOf({ ...base, DATABASE_URL: 'not a url' })).toEqual([
      'DATABASE_URL: must be a postgres:// or postgresql:// URL'
    ])
  })

  it('requires an auth secret of at least 32 characters', () => {
    expect(issuesOf({ DATABASE_URL })).toContain('BETTER_AUTH_SECRET: is required')
    expect(issuesOf({ ...base, BETTER_AUTH_SECRET: 'short' })).toEqual([
      'BETTER_AUTH_SECRET: must be at least 32 characters (use `openssl rand -base64 32`)'
    ])
  })

  it('treats empty Google credentials as unset (the .env.example lines)', () => {
    expect(loadConfig({ ...base, GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' }).google).toBeNull()
  })

  it('requires both Google credentials or neither', () => {
    expect(issuesOf({ ...base, GOOGLE_CLIENT_ID: 'only-id' })).toEqual([
      'GOOGLE_CLIENT_ID: set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither'
    ])
    expect(loadConfig({ ...base, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' }).google).toEqual({
      clientId: 'id',
      clientSecret: 'secret'
    })
  })

  it('takes object storage with all four settings, or none (#154)', () => {
    const storage = {
      STORAGE_ENDPOINT: 'http://localhost:8333/',
      STORAGE_BUCKET: 'ekagram-catalog',
      STORAGE_ACCESS_KEY_ID: 'id',
      STORAGE_SECRET_ACCESS_KEY: 'secret'
    }
    expect(loadConfig(base).storage).toBeNull()
    expect(loadConfig({ ...base, ...storage }).storage).toEqual({
      endpoint: 'http://localhost:8333',
      publicEndpoint: 'http://localhost:8333',
      region: 'auto',
      bucket: 'ekagram-catalog',
      accessKeyId: 'id',
      secretAccessKey: 'secret'
    })
    const halfDone =
      'STORAGE_ENDPOINT: set all of STORAGE_ENDPOINT, STORAGE_BUCKET, STORAGE_ACCESS_KEY_ID and STORAGE_SECRET_ACCESS_KEY, or none'
    expect(issuesOf({ ...base, ...storage, STORAGE_SECRET_ACCESS_KEY: '' })).toEqual([halfDone])
    expect(issuesOf({ ...base, STORAGE_PUBLIC_ENDPOINT: 'https://files.example.com' })).toEqual([halfDone])
    expect(
      loadConfig({ ...base, ...storage, STORAGE_PUBLIC_ENDPOINT: 'https://files.example.com' }).storage
    ).toMatchObject({ endpoint: 'http://localhost:8333', publicEndpoint: 'https://files.example.com' })
  })

  it('takes download links over https only, in production (#154)', () => {
    const storage = {
      STORAGE_ENDPOINT: 'http://storage.internal:9000',
      STORAGE_BUCKET: 'ekagram-catalog',
      STORAGE_ACCESS_KEY_ID: 'id',
      STORAGE_SECRET_ACCESS_KEY: 'secret'
    }
    expect(issuesOf({ ...production, ...storage })).toEqual([
      'STORAGE_ENDPOINT: must use https in production (apps download from it)'
    ])
    expect(issuesOf({ ...production, ...storage, STORAGE_PUBLIC_ENDPOINT: 'http://cdn.example.com' })).toEqual([
      'STORAGE_PUBLIC_ENDPOINT: must use https in production (apps download from it)'
    ])
    // The API's own address may be plain http inside a network, as long as apps get https.
    expect(issuesOf({ ...production, ...storage, STORAGE_PUBLIC_ENDPOINT: 'https://files.example.com' })).toEqual([])
  })

  it('takes a 32-byte calendar token key, or derives a steady one from the auth secret', () => {
    const key = Buffer.alloc(32, 7).toString('base64')
    expect(loadConfig({ ...base, CALENDAR_TOKEN_KEY: key }).calendarTokenKey.toString('base64')).toBe(key)
    expect(issuesOf({ ...base, CALENDAR_TOKEN_KEY: 'c2hvcnQ=' })).toEqual([
      'CALENDAR_TOKEN_KEY: must be 32 bytes, base64 (use `openssl rand -base64 32`)'
    ])
    const derived = loadConfig(base).calendarTokenKey
    expect(derived).toHaveLength(32)
    expect(loadConfig(base).calendarTokenKey.equals(derived)).toBe(true)
    expect(derived.toString('utf8')).not.toContain(BETTER_AUTH_SECRET)
  })

  it('points at Google, or at a stand-in outside production only', () => {
    expect(loadConfig(base).googleEndpoints.token).toBe('https://oauth2.googleapis.com/token')
    expect(loadConfig({ ...base, GOOGLE_ENDPOINTS_URL: 'http://127.0.0.1:9999/' }).googleEndpoints).toEqual({
      auth: 'http://127.0.0.1:9999/o/oauth2/v2/auth',
      token: 'http://127.0.0.1:9999/token',
      revoke: 'http://127.0.0.1:9999/revoke',
      calendar: 'http://127.0.0.1:9999/calendar/v3'
    })
    expect(issuesOf({ ...production, GOOGLE_ENDPOINTS_URL: 'http://127.0.0.1:9999' })).toEqual([
      'GOOGLE_ENDPOINTS_URL: is for development and tests only'
    ])
  })

  it('uses Ollama for AI in development, nothing in tests, and makes production choose', () => {
    expect(loadConfig({ ...base, NODE_ENV: 'development' }).ai).toEqual([
      { id: 'ollama', model: 'qwen2.5:7b', baseUrl: 'http://localhost:11434/v1', apiKey: null }
    ])
    expect(loadConfig(base).ai).toBeNull()
    expect(issuesOf({ ...production, AI_PROVIDER: undefined })).toContain(
      'AI_PROVIDER: is required in production (ollama, groq, gemini, openrouter, cerebras, anthropic, or off)'
    )
    expect(loadConfig({ ...production, AI_PROVIDER: 'off' }).ai).toBeNull()
  })

  it('takes a provider, its model and address, fallbacks, and the keys they need', () => {
    const ai = loadConfig({
      ...base,
      AI_PROVIDER: 'groq',
      AI_MODEL: 'llama-x',
      AI_FALLBACK: 'gemini, openrouter, groq',
      GROQ_API_KEY: 'g',
      GEMINI_API_KEY: 'm',
      OPENROUTER_API_KEY: 'o'
    }).ai
    expect(ai?.map((p) => [p.id, p.model, p.apiKey])).toEqual([
      ['groq', 'llama-x', 'g'],
      ['gemini', 'gemini-2.5-flash', 'm'],
      ['openrouter', 'meta-llama/llama-3.3-70b-instruct:free', 'o']
    ])
    expect(
      loadConfig({ ...base, AI_PROVIDER: 'ollama', AI_BASE_URL: 'http://host.docker.internal:11434/v1/' }).ai?.[0]
        .baseUrl
    ).toBe('http://host.docker.internal:11434/v1')
    // Ollama's address applies wherever Ollama is used, and only there.
    const withOllama = loadConfig({
      ...base,
      AI_PROVIDER: 'groq',
      GROQ_API_KEY: 'g',
      AI_FALLBACK: 'ollama',
      OLLAMA_URL: 'http://host.docker.internal:11434/v1'
    }).ai
    expect(withOllama?.map((p) => p.baseUrl)).toEqual([
      'https://api.groq.com/openai/v1',
      'http://host.docker.internal:11434/v1'
    ])
    expect(issuesOf({ ...base, AI_PROVIDER: 'groq' })).toEqual(['GROQ_API_KEY: is required for the groq AI provider'])
    expect(issuesOf({ ...base, AI_PROVIDER: 'ollama', AI_FALLBACK: 'anthropic' })).toEqual([
      'ANTHROPIC_API_KEY: is required for the anthropic AI provider'
    ])
    expect(issuesOf({ ...base, AI_PROVIDER: 'chatgpt' })).toEqual([
      'AI_PROVIDER: "chatgpt" is not one of ollama, groq, gemini, openrouter, cerebras, anthropic, off'
    ])
    expect(loadConfig({ ...base, AI_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'a' }).ai?.[0]).toMatchObject({
      model: 'claude-opus-5-5',
      baseUrl: null
    })
  })

  it('requires SMTP_URL in production and validates its scheme', () => {
    expect(issuesOf({ ...production, SMTP_URL: undefined })).toEqual(['SMTP_URL: is required in production'])
    expect(issuesOf({ ...base, SMTP_URL: 'http://mail' })).toEqual(['SMTP_URL: must be an smtp:// or smtps:// URL'])
  })

  it('loads database-only config without the server secrets (for migrations and seeding)', () => {
    expect(loadDatabaseConfig({ DATABASE_URL })).toEqual({ env: 'production', databaseUrl: DATABASE_URL })
    expect(() => loadDatabaseConfig({})).toThrow(/DATABASE_URL: is required/)
  })
})

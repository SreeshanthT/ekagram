import { describe, expect, it } from 'vitest'
import { ConfigError, loadConfig } from './config'

const DATABASE_URL = 'postgres://ekagram:ekagram@localhost:5432/ekagram'

describe('loadConfig', () => {
  it('applies safe production defaults when only the required values are set', () => {
    expect(loadConfig({ DATABASE_URL })).toEqual({
      env: 'production',
      host: '0.0.0.0',
      port: 3000,
      databaseUrl: DATABASE_URL,
      logLevel: 'info',
      trustProxy: false
    })
  })

  it('parses values from the environment', () => {
    expect(
      loadConfig({
        NODE_ENV: 'production',
        PORT: '8080',
        LOG_LEVEL: 'warn',
        TRUST_PROXY: 'true',
        HOST: '127.0.0.1',
        DATABASE_URL: 'postgresql://u:p@db.internal:6543/app'
      })
    ).toEqual({
      env: 'production',
      host: '127.0.0.1',
      port: 8080,
      databaseUrl: 'postgresql://u:p@db.internal:6543/app',
      logLevel: 'warn',
      trustProxy: true
    })
  })

  it('fails fast listing every invalid variable', () => {
    let error: unknown
    try {
      loadConfig({ PORT: 'eighty', LOG_LEVEL: 'loud', TRUST_PROXY: 'yes', DATABASE_URL })
    } catch (err) {
      error = err
    }
    expect(error).toBeInstanceOf(ConfigError)
    const { issues, message } = error as ConfigError
    expect(issues).toHaveLength(3)
    expect(message).toContain('PORT')
    expect(message).toContain('LOG_LEVEL')
    expect(message).toContain('TRUST_PROXY')
  })

  it('rejects out-of-range ports', () => {
    expect(() => loadConfig({ PORT: '70000', DATABASE_URL })).toThrow(ConfigError)
  })

  it('requires a postgres DATABASE_URL', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL: is required/)
    expect(() => loadConfig({ DATABASE_URL: 'mysql://u:p@h/db' })).toThrow(/postgres/)
    expect(() => loadConfig({ DATABASE_URL: 'not a url' })).toThrow(ConfigError)
  })
})

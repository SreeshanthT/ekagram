import { describe, expect, it } from 'vitest'
import { ConfigError, loadConfig } from './config'

describe('loadConfig', () => {
  it('applies safe production defaults for an empty environment', () => {
    expect(loadConfig({})).toEqual({
      env: 'production',
      host: '0.0.0.0',
      port: 3000,
      logLevel: 'info',
      trustProxy: false
    })
  })

  it('parses values from the environment', () => {
    expect(
      loadConfig({ NODE_ENV: 'production', PORT: '8080', LOG_LEVEL: 'warn', TRUST_PROXY: 'true', HOST: '127.0.0.1' })
    ).toEqual({ env: 'production', host: '127.0.0.1', port: 8080, logLevel: 'warn', trustProxy: true })
  })

  it('fails fast listing every invalid variable', () => {
    let error: unknown
    try {
      loadConfig({ PORT: 'eighty', LOG_LEVEL: 'loud', TRUST_PROXY: 'yes' })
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
    expect(() => loadConfig({ PORT: '70000' })).toThrow(ConfigError)
  })
})

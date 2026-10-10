import { describe, expect, it } from 'vitest'
import { REMOTE_CONFIG_DEFAULTS, compareVersions, readRemoteConfig } from './constants'
import { remoteConfigSchema, remoteConfigValueSchema } from './remote-config'

describe('remote config (#159)', () => {
  it('orders versions by number, not as text', () => {
    expect(compareVersions('0.10.0', '0.9.0')).toBeGreaterThan(0)
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0)
    expect(compareVersions('1.2.0-beta.1', '1.2.0')).toBeLessThan(0)
    expect(compareVersions('1.2.0-beta.2', '1.2.0-beta.10')).toBeLessThan(0)
    expect(compareVersions('1.2.1-beta.1', '1.2.0')).toBeGreaterThan(0)
    expect(compareVersions('0.1.0', '0.1.1')).toBeLessThan(0)
    expect(compareVersions('2.0.0', '10.0.0')).toBeLessThan(0)
  })

  it('takes a boolean for a flag and a version for a version key', () => {
    expect(remoteConfigValueSchema('ai.enabled').safeParse(false).success).toBe(true)
    expect(remoteConfigValueSchema('ai.enabled').safeParse('off').success).toBe(false)
    expect(remoteConfigValueSchema('client.minVersion.web').safeParse('1.4.0').success).toBe(true)
    expect(remoteConfigValueSchema('client.minVersion.web').safeParse('latest').success).toBe(false)
    expect(remoteConfigSchema.parse(REMOTE_CONFIG_DEFAULTS)).toEqual(REMOTE_CONFIG_DEFAULTS)
  })

  it('reads a config defensively: wrong or missing keys keep their defaults', () => {
    expect(readRemoteConfig(null)).toEqual(REMOTE_CONFIG_DEFAULTS)
    expect(readRemoteConfig({ 'ai.enabled': false, 'client.minVersion.web': 'soon', extra: 1 })).toEqual({
      ...REMOTE_CONFIG_DEFAULTS,
      'ai.enabled': false
    })
  })
})

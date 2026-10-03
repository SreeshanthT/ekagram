import { describe, expect, it } from 'vitest'
import { configurePlatform, platform, type PlatformApi } from './platform'

describe('platform registry', () => {
  it('throws a clear error if the UI uses the platform before an app configures it', () => {
    expect(() => platform.tasks).toThrow('configurePlatform() must be called')
  })

  it('forwards to the configured implementation, including one swapped in later', async () => {
    const first = { tasks: { getAll: async () => [] } } as unknown as PlatformApi
    configurePlatform(first)
    expect(platform.tasks).toBe(first.tasks)

    const capabilities = {
      windows: false,
      globalShortcuts: false,
      fileBackup: true,
      dataExport: true,
      accounts: false,
      signOutKeepsData: true,
      focusMode: true,
      browser: false
    }
    configurePlatform({ ...first, capabilities })
    expect(platform.capabilities).toEqual(capabilities)
    await expect(platform.tasks.getAll()).resolves.toEqual([])
  })
})

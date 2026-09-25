import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@ekagram/contract'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, IpcHandler>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => handlers.set(channel, fn)
  }
}))

const dbMocks = {
  getSettings: vi.fn(),
  saveSettings: vi.fn()
}
vi.mock('../db', () => dbMocks)

const broadcast = vi.fn()
vi.mock('../windowManager', () => ({ broadcast }))

beforeEach(async () => {
  vi.clearAllMocks()
  handlers.clear()
  const { registerSettingsHandlers } = await import('./settingsHandlers')
  registerSettingsHandlers()
})

describe('settings:get', () => {
  it('does not broadcast on a plain read', () => {
    dbMocks.getSettings.mockReturnValue(DEFAULT_SETTINGS)
    handlers.get('settings:get')!(null)
    expect(broadcast).not.toHaveBeenCalled()
  })
})

describe('settings:save', () => {
  it('broadcasts the saved settings after saving', async () => {
    const saved = { ...DEFAULT_SETTINGS, workDurationMin: 50 }
    dbMocks.saveSettings.mockResolvedValue(saved)

    const result = await handlers.get('settings:save')!(null, { ...DEFAULT_SETTINGS, workDurationMin: 50 })

    expect(result).toEqual(saved)
    expect(broadcast).toHaveBeenCalledWith('settings:changed', saved)
  })
})

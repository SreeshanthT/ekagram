import { beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, IpcHandler>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => handlers.set(channel, fn)
  }
}))

const dbMocks = {
  getOnboardingCompleted: vi.fn(),
  setOnboardingCompleted: vi.fn()
}
vi.mock('../db', () => dbMocks)

beforeEach(async () => {
  vi.clearAllMocks()
  handlers.clear()
  const { registerOnboardingHandlers } = await import('./onboardingHandlers')
  registerOnboardingHandlers()
})

describe('onboarding:getCompleted', () => {
  it('returns the db value', () => {
    dbMocks.getOnboardingCompleted.mockReturnValue(true)
    expect(handlers.get('onboarding:getCompleted')!(null)).toBe(true)
  })
})

describe('onboarding:complete', () => {
  it('delegates to setOnboardingCompleted', async () => {
    await handlers.get('onboarding:complete')!(null)
    expect(dbMocks.setOnboardingCompleted).toHaveBeenCalled()
  })
})

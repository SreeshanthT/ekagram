import { beforeEach, describe, expect, it, vi } from 'vitest'

type Listener = (...args: unknown[]) => void
const listeners = new Map<string, Listener>()

const autoUpdaterMock = {
  autoDownload: false,
  autoInstallOnAppQuit: false,
  on: vi.fn((event: string, cb: Listener) => {
    listeners.set(event, cb)
  }),
  checkForUpdates: vi.fn(),
  quitAndInstall: vi.fn()
}
vi.mock('electron-updater', () => ({ autoUpdater: autoUpdaterMock }))

const showMessageBoxSync = vi.fn()
const appMock = { isPackaged: true }
vi.mock('electron', () => ({
  dialog: { showMessageBoxSync },
  app: appMock
}))

const warn = vi.fn()
vi.mock('./logger', () => ({ log: { warn } }))

beforeEach(() => {
  vi.clearAllMocks()
  listeners.clear()
  appMock.isPackaged = true
  autoUpdaterMock.autoDownload = false
  autoUpdaterMock.autoInstallOnAppQuit = false
  autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined)
})

describe('initAutoUpdater', () => {
  it('does nothing outside a packaged build', async () => {
    appMock.isPackaged = false
    const { initAutoUpdater } = await import('./autoUpdate')
    initAutoUpdater()

    expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled()
    expect(autoUpdaterMock.on).not.toHaveBeenCalled()
  })

  it('enables auto-download and install-on-quit, then checks for updates', async () => {
    const { initAutoUpdater } = await import('./autoUpdate')
    initAutoUpdater()

    expect(autoUpdaterMock.autoDownload).toBe(true)
    expect(autoUpdaterMock.autoInstallOnAppQuit).toBe(true)
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalled()
  })

  it('logs a warning instead of crashing when the check rejects', async () => {
    autoUpdaterMock.checkForUpdates.mockRejectedValue(new Error('network down'))
    const { initAutoUpdater } = await import('./autoUpdate')
    initAutoUpdater()
    await new Promise((r) => setTimeout(r, 0))

    expect(warn).toHaveBeenCalled()
  })

  it('logs a warning on an "error" event instead of crashing', async () => {
    const { initAutoUpdater } = await import('./autoUpdate')
    initAutoUpdater()

    listeners.get('error')!(new Error('boom'))

    expect(warn).toHaveBeenCalled()
  })

  it('prompts to restart once an update finishes downloading, and installs on "Restart now"', async () => {
    showMessageBoxSync.mockReturnValue(0)
    const { initAutoUpdater } = await import('./autoUpdate')
    initAutoUpdater()

    listeners.get('update-downloaded')!({ version: '1.2.3' })

    expect(showMessageBoxSync).toHaveBeenCalled()
    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalled()
  })

  it('does not install when the user picks "Later"', async () => {
    showMessageBoxSync.mockReturnValue(1)
    const { initAutoUpdater } = await import('./autoUpdate')
    initAutoUpdater()

    listeners.get('update-downloaded')!({ version: '1.2.3' })

    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
  })
})

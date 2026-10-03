import { beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, IpcHandler>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => handlers.set(channel, fn)
  }
}))

const windows = { openFocusWindow: vi.fn(), openMiniWindow: vi.fn(), openStickyWindow: vi.fn() }
vi.mock('../windowManager', () => windows)

beforeEach(async () => {
  vi.clearAllMocks()
  handlers.clear()
  const { registerWindowHandlers } = await import('./windowHandlers')
  registerWindowHandlers()
})

describe('windows:openSticky', () => {
  it('floats the given note', async () => {
    await handlers.get('windows:openSticky')!(null, 'note-1')
    expect(windows.openStickyWindow).toHaveBeenCalledWith('note-1')
  })

  it('refuses anything but a note id, before opening a window', async () => {
    for (const bad of [undefined, '', 42, { id: 'x' }, 'x'.repeat(201)]) {
      await expect(async () => handlers.get('windows:openSticky')!(null, bad)).rejects.toThrow()
    }
    expect(windows.openStickyWindow).not.toHaveBeenCalled()
  })
})

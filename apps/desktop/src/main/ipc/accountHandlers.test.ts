import { beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, IpcHandler>()

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn() }))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => handlers.set(channel, fn)
  },
  dialog
}))
const writeFile = vi.hoisted(() => vi.fn())
vi.mock('fs/promises', () => ({ writeFile }))

const service = {
  getStatus: vi.fn(),
  signIn: vi.fn(),
  signUp: vi.fn(),
  signOut: vi.fn(),
  syncNow: vi.fn(),
  exportData: vi.fn(),
  listDevices: vi.fn(),
  revokeDevice: vi.fn(),
  requestDeletion: vi.fn(),
  cancelDeletion: vi.fn()
}
vi.mock('../account', () => ({ accountService: () => service }))

beforeEach(async () => {
  vi.clearAllMocks()
  handlers.clear()
  const { registerAccountHandlers } = await import('./accountHandlers')
  registerAccountHandlers()
})

describe('account IPC', () => {
  it('passes valid credentials to the account service', async () => {
    service.signIn.mockResolvedValue({ ok: true })
    const input = { email: 'a@example.com', password: 'pw' }
    expect(await handlers.get('account:signIn')!(null, input)).toEqual({ ok: true })
    expect(service.signIn).toHaveBeenCalledWith(input)
  })

  it('rejects malformed input from the renderer without calling the service', async () => {
    expect(await handlers.get('account:signIn')!(null, { email: 'not-an-email', password: 'pw' })).toEqual({
      ok: false,
      reason: 'invalid_input'
    })
    expect(
      await handlers.get('account:signUp')!(null, { name: 'A', email: 'a@example.com', password: 'short' })
    ).toEqual({
      ok: false,
      reason: 'invalid_input'
    })
    expect(await handlers.get('account:signIn')!(null, 'oops')).toEqual({ ok: false, reason: 'invalid_input' })
    expect(service.signIn).not.toHaveBeenCalled()
    expect(service.signUp).not.toHaveBeenCalled()
  })

  it('exposes status, sign-out and sync now', async () => {
    service.getStatus.mockReturnValue({ user: null, sync: null })
    expect(await handlers.get('account:getStatus')!(null)).toEqual({ user: null, sync: null })
    await handlers.get('account:signOut')!(null)
    await handlers.get('account:syncNow')!(null)
    expect(service.signOut).toHaveBeenCalled()
    expect(service.syncNow).toHaveBeenCalled()
  })
})

describe('account management IPC', () => {
  it('validates the device id before signing a device out', async () => {
    expect(await handlers.get('account:revokeDevice')!(null, '')).toEqual({ ok: false, reason: 'invalid_input' })
    service.revokeDevice.mockResolvedValue({ ok: true })
    expect(await handlers.get('account:revokeDevice')!(null, 's1')).toEqual({ ok: true })
    expect(service.revokeDevice).toHaveBeenCalledWith('s1')
  })

  it('asks where to save first, so cancelling fetches nothing', async () => {
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true })
    expect(await handlers.get('account:exportData')!(null)).toEqual({ success: false })
    expect(service.exportData).not.toHaveBeenCalled()
    expect(writeFile).not.toHaveBeenCalled()
  })

  it('saves the export, and explains a fetch or a save that failed', async () => {
    service.exportData.mockResolvedValue({ ok: true, value: { format: 'ekagram-export' } })
    dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: 'C:/out.json' })
    expect(await handlers.get('account:exportData')!(null)).toEqual({ success: true, paths: ['C:/out.json'] })
    expect(writeFile).toHaveBeenCalledWith('C:/out.json', JSON.stringify({ format: 'ekagram-export' }, null, 2))

    writeFile.mockRejectedValueOnce(new Error('EACCES'))
    expect(await handlers.get('account:exportData')!(null)).toEqual({ success: false, error: 'save_failed' })

    service.exportData.mockResolvedValue({ ok: false, reason: 'offline' })
    expect(await handlers.get('account:exportData')!(null)).toEqual({ success: false, error: 'offline' })
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, IpcHandler>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => handlers.set(channel, fn)
  }
}))

const service = {
  getStatus: vi.fn(),
  signIn: vi.fn(),
  signUp: vi.fn(),
  signOut: vi.fn(),
  syncNow: vi.fn()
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

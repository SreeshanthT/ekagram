import { beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, IpcHandler>()
const listeners = new Map<string, IpcHandler>()

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn() }))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => handlers.set(channel, fn),
    on: (channel: string, fn: IpcHandler) => listeners.set(channel, fn)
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
  cancelDeletion: vi.fn(),
  runAi: vi.fn(),
  aiChat: vi.fn(),
  clearAiChat: vi.fn(),
  clearAllAiChats: vi.fn()
}
vi.mock('../account', () => ({ accountService: () => service }))

beforeEach(async () => {
  vi.clearAllMocks()
  handlers.clear()
  const { registerAccountHandlers } = await import('./accountHandlers')
  registerAccountHandlers()
})

/** The window a request came from, as IPC events carry it. */
function sender(id = 1) {
  const sent: unknown[][] = []
  const once = new Map<string, () => void>()
  return {
    sent,
    once,
    event: {
      sender: {
        id,
        send: (...args: unknown[]) => sent.push(args),
        isDestroyed: () => false,
        once: (name: string, fn: () => void) => once.set(name, fn),
        off: (name: string) => once.delete(name)
      }
    }
  }
}

describe('AI requests over IPC', () => {
  it('sends the text back to the window that asked, as it arrives', async () => {
    service.runAi.mockImplementation(async (_f: string, _i: unknown, onDelta: (t: string) => void) => {
      onDelta('Hel')
      onDelta('lo')
      return { ok: true, text: 'Hello' }
    })
    const w = sender()
    const result = await handlers.get('ai:run')!(w.event, { id: 'r1', feature: 'check', input: {} })
    expect(result).toEqual({ ok: true, text: 'Hello' })
    expect(w.sent).toEqual([
      ['ai:delta', 'r1', 'Hel'],
      ['ai:delta', 'r1', 'lo']
    ])
    // Done: no longer watching the window.
    expect(w.once.size).toBe(0)
  })

  it('stops a request when its window says so, or closes', async () => {
    let signal: AbortSignal | undefined
    service.runAi.mockImplementation(
      (_f: string, _i: unknown, _d: unknown, s: AbortSignal) =>
        new Promise((resolve) => {
          signal = s
          s.addEventListener('abort', () => resolve({ ok: false, reason: 'cancelled', partial: '' }))
        })
    )
    const w = sender(7)
    const running = handlers.get('ai:run')!(w.event, { id: 'r2', feature: 'check', input: {} })
    // Another window can't stop it.
    listeners.get('ai:cancel')!(sender(8).event, 'r2')
    expect(signal?.aborted).toBe(false)
    listeners.get('ai:cancel')!(w.event, 'r2')
    expect(await running).toMatchObject({ reason: 'cancelled' })

    const again = handlers.get('ai:run')!(w.event, { id: 'r3', feature: 'check', input: {} })
    w.once.get('destroyed')!()
    expect(await again).toMatchObject({ reason: 'cancelled' })
  })

  it('reads and clears a conversation, only for a task or note', async () => {
    service.aiChat.mockResolvedValue({ ok: true, chat: { messages: [] } })
    service.clearAiChat.mockResolvedValue({ ok: true })
    const subject = { kind: 'note', id: 'n1' }
    expect(await handlers.get('ai:chat')!(null, subject)).toEqual({ ok: true, chat: { messages: [] } })
    expect(await handlers.get('ai:clearChat')!(null, subject)).toEqual({ ok: true })
    expect(service.clearAiChat).toHaveBeenCalledWith(subject)
    expect(await handlers.get('ai:chat')!(null, { kind: 'folder', id: 'x' })).toEqual({
      ok: false,
      reason: 'invalid_input'
    })
  })

  it('refuses a malformed request', async () => {
    expect(await handlers.get('ai:run')!(sender().event, { feature: 'check' })).toEqual({
      ok: false,
      reason: 'invalid_input',
      partial: ''
    })
    expect(service.runAi).not.toHaveBeenCalled()
  })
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

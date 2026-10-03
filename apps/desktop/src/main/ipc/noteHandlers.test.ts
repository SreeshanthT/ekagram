import { beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, IpcHandler>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => handlers.set(channel, fn)
  }
}))

const dbMocks = {
  getNotes: vi.fn(),
  createNote: vi.fn(),
  updateNote: vi.fn(),
  deleteNote: vi.fn()
}
vi.mock('../db', () => dbMocks)

const broadcast = vi.fn()
vi.mock('../windowManager', () => ({ broadcast }))

beforeEach(async () => {
  vi.clearAllMocks()
  handlers.clear()
  const { registerNoteHandlers } = await import('./noteHandlers')
  registerNoteHandlers()
})

describe('note handlers', () => {
  it('tells the other windows after a write, never after a read', async () => {
    dbMocks.getNotes.mockReturnValue([])
    handlers.get('notes:getAll')!(null)
    expect(broadcast).not.toHaveBeenCalled()

    const event = { sender: { id: 1 } }
    await handlers.get('notes:create')!(event, { kind: 'sticky', title: '', body: 'Hi' })
    await handlers.get('notes:update')!(event, 'n1', { pinned: true })
    await handlers.get('notes:delete')!(event, 'n1')
    expect(dbMocks.updateNote).toHaveBeenCalledWith('n1', { pinned: true })
    expect(broadcast).toHaveBeenCalledTimes(3)
    expect(broadcast).toHaveBeenCalledWith('notes:changed', null, event.sender)
  })

  it('rejects payloads the contract rejects, before touching the database', async () => {
    await expect(handlers.get('notes:create')!(null, { kind: 'board', title: '', body: '' })).rejects.toThrow()
    await expect(
      handlers.get('notes:create')!(null, { kind: 'note', title: '', body: '', color: 'red' })
    ).rejects.toThrow()
    await expect(handlers.get('notes:update')!(null, 'n1', { pinned: 'yes' })).rejects.toThrow()
    await expect(handlers.get('notes:delete')!(null, '')).rejects.toThrow()
    expect(dbMocks.createNote).not.toHaveBeenCalled()
    expect(dbMocks.updateNote).not.toHaveBeenCalled()
    expect(dbMocks.deleteNote).not.toHaveBeenCalled()
  })
})

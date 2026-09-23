import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarStatus, Task } from '@shared/types'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, IpcHandler>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => handlers.set(channel, fn)
  }
}))

const dbMocks = {
  getTasks: vi.fn((): Task[] => [])
}
vi.mock('../db', () => dbMocks)

const broadcast = vi.fn()
vi.mock('../windowManager', () => ({ broadcast }))

const syncEngineMocks = {
  getCalendarStatus: vi.fn(),
  connectCalendar: vi.fn(),
  disconnectCalendar: vi.fn(),
  syncNow: vi.fn()
}
vi.mock('../calendar/syncEngine', () => syncEngineMocks)

const DISCONNECTED: CalendarStatus = { connected: false, calendarName: null, lastSyncedAt: null, syncing: false }
const CONNECTED: CalendarStatus = { connected: true, calendarName: 'Ekagram Tasks', lastSyncedAt: null, syncing: false }

beforeEach(async () => {
  vi.clearAllMocks()
  handlers.clear()
  syncEngineMocks.getCalendarStatus.mockResolvedValue(DISCONNECTED)
  const { registerCalendarHandlers } = await import('./calendarHandlers')
  registerCalendarHandlers()
})

describe('calendar:getStatus', () => {
  it('does not broadcast on a plain read', async () => {
    syncEngineMocks.getCalendarStatus.mockResolvedValue(DISCONNECTED)
    await handlers.get('calendar:getStatus')!(null)
    expect(broadcast).not.toHaveBeenCalled()
  })
})

describe('calendar:connect', () => {
  it('broadcasts the new status and kicks off a background sync', async () => {
    syncEngineMocks.connectCalendar.mockResolvedValue(CONNECTED)
    syncEngineMocks.syncNow.mockResolvedValue({ status: CONNECTED, pushed: 0, pulled: 0 })

    const result = await handlers.get('calendar:connect')!(null)

    expect(result).toEqual(CONNECTED)
    expect(broadcast).toHaveBeenCalledWith('calendar:changed', CONNECTED)
  })

  it('propagates a connect failure without broadcasting', async () => {
    syncEngineMocks.connectCalendar.mockRejectedValue(new Error('OAuth denied'))

    await expect(handlers.get('calendar:connect')!(null)).rejects.toThrow('OAuth denied')
    expect(broadcast).not.toHaveBeenCalled()
  })
})

describe('calendar:disconnect', () => {
  it('broadcasts both calendar:changed and tasks:changed', async () => {
    syncEngineMocks.disconnectCalendar.mockResolvedValue(DISCONNECTED)
    dbMocks.getTasks.mockReturnValue([{ id: 't1' } as Task])

    const result = await handlers.get('calendar:disconnect')!(null)

    expect(result).toEqual(DISCONNECTED)
    expect(broadcast).toHaveBeenCalledWith('calendar:changed', DISCONNECTED)
    expect(broadcast).toHaveBeenCalledWith('tasks:changed', [{ id: 't1' }])
  })
})

describe('calendar:syncNow', () => {
  it('broadcasts tasks:changed only when something actually changed', async () => {
    syncEngineMocks.syncNow.mockResolvedValue({ status: CONNECTED, pushed: 0, pulled: 0 })

    await handlers.get('calendar:syncNow')!(null)

    expect(broadcast).toHaveBeenCalledWith('calendar:changed', CONNECTED)
    expect(broadcast).not.toHaveBeenCalledWith('tasks:changed', expect.anything())
  })

  it('broadcasts tasks:changed when the sync pushed or pulled changes', async () => {
    syncEngineMocks.syncNow.mockResolvedValue({ status: CONNECTED, pushed: 1, pulled: 2 })
    dbMocks.getTasks.mockReturnValue([{ id: 't1' } as Task])

    const result = await handlers.get('calendar:syncNow')!(null)

    expect(result).toEqual({ status: CONNECTED, pushed: 1, pulled: 2 })
    expect(broadcast).toHaveBeenCalledWith('tasks:changed', [{ id: 't1' }])
  })
})

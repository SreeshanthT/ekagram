import { beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, IpcHandler>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => handlers.set(channel, fn)
  }
}))

const dbMocks = { getEvents: vi.fn(), createEvent: vi.fn(), updateEvent: vi.fn(), deleteEvent: vi.fn() }
vi.mock('../db', () => dbMocks)

const broadcast = vi.fn()
vi.mock('../windowManager', () => ({ broadcast }))

const sender = { id: 1 }
const standup = {
  title: 'Standup',
  allDay: false,
  start: '2026-10-05T09:00',
  end: '2026-10-05T09:15',
  timeZone: 'Europe/London'
}

beforeEach(async () => {
  vi.clearAllMocks()
  handlers.clear()
  const { registerEventHandlers } = await import('./eventHandlers')
  registerEventHandlers()
})

describe('event handlers', () => {
  it('tells the other windows after a write, never after a read', async () => {
    handlers.get('events:getAll')!({ sender })
    expect(broadcast).not.toHaveBeenCalled()
    await handlers.get('events:create')!({ sender }, standup)
    await handlers.get('events:update')!({ sender }, 'e1', { title: 'Renamed' })
    await handlers.get('events:delete')!({ sender }, 'e1')
    expect(broadcast).toHaveBeenCalledTimes(3)
    expect(broadcast).toHaveBeenCalledWith('events:changed', null, sender)
  })

  it('rejects payloads the contract rejects, before touching the database', async () => {
    await expect(handlers.get('events:create')!({ sender }, { ...standup, timeZone: 'Mars/Olympus' })).rejects.toThrow()
    await expect(handlers.get('events:create')!({ sender }, { ...standup, rrule: 'FREQ=HOURLY' })).rejects.toThrow()
    await expect(handlers.get('events:update')!({ sender }, 'e1', { reminders: [-5] })).rejects.toThrow()
    await expect(handlers.get('events:delete')!({ sender }, '')).rejects.toThrow()
    expect(dbMocks.createEvent).not.toHaveBeenCalled()
    expect(dbMocks.updateEvent).not.toHaveBeenCalled()
    expect(dbMocks.deleteEvent).not.toHaveBeenCalled()
  })
})

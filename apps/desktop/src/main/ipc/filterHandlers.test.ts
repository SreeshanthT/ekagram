import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedFilter } from '@ekagram/contract'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, IpcHandler>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => handlers.set(channel, fn)
  }
}))

const dbMocks = {
  getSavedFilters: vi.fn(),
  createSavedFilter: vi.fn(),
  deleteSavedFilter: vi.fn()
}
vi.mock('../db', () => dbMocks)

const broadcast = vi.fn()
vi.mock('../windowManager', () => ({ broadcast }))

function makeFilter(overrides: Partial<SavedFilter> = {}): SavedFilter {
  return {
    id: 'f1',
    name: 'Urgent work',
    tags: ['urgent', 'work'],
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

beforeEach(async () => {
  vi.clearAllMocks()
  handlers.clear()
  const { registerFilterHandlers } = await import('./filterHandlers')
  registerFilterHandlers()
})

describe('filters:getAll', () => {
  it('does not broadcast on a plain read', () => {
    dbMocks.getSavedFilters.mockReturnValue([])
    handlers.get('filters:getAll')!(null)
    expect(broadcast).not.toHaveBeenCalled()
  })
})

describe('filters:create', () => {
  it('broadcasts the refreshed filter list after creating', async () => {
    const created = makeFilter()
    dbMocks.createSavedFilter.mockResolvedValue(created)
    dbMocks.getSavedFilters.mockReturnValue([created])

    const result = await handlers.get('filters:create')!(null, { name: 'Urgent work', tags: ['urgent', 'work'] })

    expect(result).toEqual(created)
    expect(broadcast).toHaveBeenCalledWith('filters:changed', [created])
  })
})

describe('filters:delete', () => {
  it('broadcasts the refreshed filter list after deleting', async () => {
    dbMocks.deleteSavedFilter.mockResolvedValue(undefined)
    dbMocks.getSavedFilters.mockReturnValue([])

    await handlers.get('filters:delete')!(null, 'f1')

    expect(broadcast).toHaveBeenCalledWith('filters:changed', [])
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '@ekagram/contract'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, IpcHandler>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => handlers.set(channel, fn)
  }
}))

const dbMocks = {
  getProjects: vi.fn(),
  createProject: vi.fn(),
  deleteProject: vi.fn()
}
vi.mock('../db', () => dbMocks)

const broadcast = vi.fn()
vi.mock('../windowManager', () => ({ broadcast }))

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    name: 'Project',
    color: '#3555db',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

beforeEach(async () => {
  vi.clearAllMocks()
  handlers.clear()
  const { registerProjectHandlers } = await import('./projectHandlers')
  registerProjectHandlers()
})

describe('projects:getAll', () => {
  it('does not broadcast on a plain read', () => {
    dbMocks.getProjects.mockReturnValue([])
    handlers.get('projects:getAll')!(null)
    expect(broadcast).not.toHaveBeenCalled()
  })
})

describe('projects:create', () => {
  it('broadcasts the refreshed project list after creating', async () => {
    const created = makeProject()
    dbMocks.createProject.mockResolvedValue(created)
    dbMocks.getProjects.mockReturnValue([created])

    const result = await handlers.get('projects:create')!(null, { name: 'Project', color: '#3555db' })

    expect(result).toEqual(created)
    expect(broadcast).toHaveBeenCalledWith('projects:changed', [created])
  })
})

describe('projects:delete', () => {
  it('broadcasts the refreshed project list after deleting', async () => {
    dbMocks.deleteProject.mockResolvedValue(undefined)
    dbMocks.getProjects.mockReturnValue([])

    await handlers.get('projects:delete')!(null, 'p1')

    expect(broadcast).toHaveBeenCalledWith('projects:changed', [])
  })
})

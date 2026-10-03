import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Task } from '@ekagram/contract'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, IpcHandler>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => handlers.set(channel, fn)
  }
}))

const dbMocks = {
  getTasks: vi.fn(),
  createTask: vi.fn(),
  updateTask: vi.fn(),
  softDeleteTask: vi.fn(),
  restoreTask: vi.fn(),
  deleteTask: vi.fn(),
  completeRecurringTask: vi.fn()
}
vi.mock('../db', () => dbMocks)

const broadcast = vi.fn()
vi.mock('../windowManager', () => ({ broadcast }))

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    title: 'Task',
    dueDate: '2026-01-14',
    completed: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    estimatedPomodoros: 1,
    completedPomodoros: 0,
    priority: false,
    subtasks: [],
    recurrence: null,
    projectId: null,
    tags: [],
    order: 0,
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

/** The window that asked: it isn't told about its own change. */
const event = { sender: { id: 1 } }

beforeEach(async () => {
  vi.clearAllMocks()
  handlers.clear()
  const { registerTaskHandlers } = await import('./taskHandlers')
  registerTaskHandlers()
})

describe('tasks:getAll', () => {
  it('does not broadcast on a plain read', () => {
    dbMocks.getTasks.mockReturnValue([])
    handlers.get('tasks:getAll')!(null)
    expect(broadcast).not.toHaveBeenCalled()
  })
})

describe('tasks:create', () => {
  it('broadcasts the refreshed task list after creating', async () => {
    const created = makeTask()
    dbMocks.createTask.mockResolvedValue(created)
    dbMocks.getTasks.mockReturnValue([created])

    const result = await handlers.get('tasks:create')!(event, { title: 'Task', dueDate: '2026-01-14' })

    expect(result).toEqual(created)
    expect(broadcast).toHaveBeenCalledWith('tasks:changed', [created], event.sender)
  })
})

describe('tasks:update', () => {
  it('broadcasts the refreshed task list after updating', async () => {
    const updated = makeTask({ title: 'Updated' })
    dbMocks.updateTask.mockResolvedValue(updated)
    dbMocks.getTasks.mockReturnValue([updated])

    await handlers.get('tasks:update')!(event, 't1', {
      title: 'Updated',
      notes: '',
      dueDate: '2026-01-14',
      completed: false,
      completedAt: null,
      estimatedPomodoros: 1,
      completedPomodoros: 0,
      priority: false,
      subtasks: [],
      recurrence: null,
      projectId: null,
      order: 0
    })

    expect(broadcast).toHaveBeenCalledWith('tasks:changed', [updated], event.sender)
  })
})

describe('tasks:delete', () => {
  it('broadcasts the refreshed task list after soft-deleting', async () => {
    dbMocks.softDeleteTask.mockResolvedValue(undefined)
    dbMocks.getTasks.mockReturnValue([])

    await handlers.get('tasks:delete')!(event, 't1')

    expect(broadcast).toHaveBeenCalledWith('tasks:changed', [], event.sender)
  })
})

describe('tasks:restore', () => {
  it('broadcasts the refreshed task list after restoring', async () => {
    const restored = makeTask()
    dbMocks.restoreTask.mockResolvedValue(restored)
    dbMocks.getTasks.mockReturnValue([restored])

    await handlers.get('tasks:restore')!(event, 't1')

    expect(broadcast).toHaveBeenCalledWith('tasks:changed', [restored], event.sender)
  })
})

describe('tasks:purge', () => {
  it('broadcasts the refreshed task list after a hard delete', async () => {
    dbMocks.deleteTask.mockResolvedValue(undefined)
    dbMocks.getTasks.mockReturnValue([])

    await handlers.get('tasks:purge')!(event, 't1')

    expect(broadcast).toHaveBeenCalledWith('tasks:changed', [], event.sender)
  })
})

describe('tasks:completeRecurring', () => {
  it('broadcasts the refreshed task list after completing a recurring task', async () => {
    const completedTask = makeTask({ completed: true })
    const nextTask = makeTask({ id: 't2', dueDate: '2026-01-21' })
    dbMocks.completeRecurringTask.mockResolvedValue({ completedTask, nextTask })
    dbMocks.getTasks.mockReturnValue([completedTask, nextTask])

    const result = await handlers.get('tasks:completeRecurring')!(event, 't1', '2026-01-14T00:00:00.000Z', {
      title: 'Task',
      dueDate: '2026-01-21'
    })

    expect(result).toEqual({ completedTask, nextTask })
    expect(broadcast).toHaveBeenCalledWith('tasks:changed', [completedTask, nextTask], event.sender)
  })
})

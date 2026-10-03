import { describe, expect, it } from 'vitest'
import type { Task } from '@ekagram/contract'
import { tasksToCsv } from './export'

const task: Task = {
  id: 't1',
  title: 'Water plants',
  dueDate: '2026-10-03',
  completed: false,
  createdAt: '2026-10-01T09:00:00.000Z',
  completedAt: null,
  estimatedPomodoros: 1,
  completedPomodoros: 0,
  priority: false,
  subtasks: [],
  recurrence: { type: 'weekly' },
  projectId: null,
  tags: [],
  order: 0,
  updatedAt: '2026-10-01T09:00:00.000Z'
}

describe('CSV export', () => {
  it('writes a recurring task’s rule as JSON, not [object Object]', () => {
    const row = tasksToCsv([task], []).split('\n')[1]
    expect(row).toContain('"{""type"":""weekly""}"')
    expect(row).not.toContain('[object Object]')
  })
})

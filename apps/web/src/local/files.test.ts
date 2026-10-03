import { describe, expect, it } from 'vitest'
import { readBackup } from './files'

const backup = (overrides: object = {}) =>
  JSON.stringify({
    format: 'ekagram-backup',
    version: 1,
    exportedAt: '2026-10-03T09:00:00.000Z',
    tasks: [
      {
        id: 't1',
        title: 'T',
        dueDate: '2026-10-03',
        completed: false,
        createdAt: '2026-10-03T09:00:00.000Z',
        completedAt: null,
        estimatedPomodoros: 1,
        completedPomodoros: 0,
        priority: false,
        subtasks: [],
        recurrence: null,
        projectId: null,
        tags: [],
        order: 0,
        updatedAt: '2026-10-03T09:00:00.000Z',
        deletedAt: null
      }
    ],
    projects: [],
    sessions: [],
    filters: [],
    settings: [{ key: 'workDurationMin', value: 50, updatedAt: '2026-10-03T09:00:00.000Z' }],
    ...overrides
  })

describe('reading a backup file', () => {
  it('accepts an Ekagram backup', () => {
    const file = readBackup(backup())
    expect(typeof file).toBe('object')
    expect((file as { tasks: unknown[] }).tasks).toHaveLength(1)
  })

  it('explains what is wrong with anything else', () => {
    expect(readBackup('not json')).toBe('This file isn’t an Ekagram backup.')
    expect(readBackup(JSON.stringify({ tasks: [] }))).toBe('This file isn’t an Ekagram backup.')
    expect(readBackup(backup({ version: 2 }))).toBe('This backup was made by a newer version of Ekagram.')
    expect(readBackup(backup({ tasks: [{ title: 'no id' }] }))).toBe('This backup is damaged.')
    expect(readBackup(backup({ settings: 'nope' }))).toBe('This backup is damaged.')
  })

  it('refuses records missing what the app needs', () => {
    const noSubtasks = { id: 't1', updatedAt: 'x', deletedAt: null, title: 'T', dueDate: '2026-10-03' }
    expect(readBackup(backup({ tasks: [noSubtasks] }))).toBe('This backup is damaged.')
    expect(readBackup(backup({ settings: [{ key: 'workDurationMin', value: 1 }] }))).toBe('This backup is damaged.')
  })

  it('accepts backups from before notes, and checks notes in newer ones', () => {
    expect((readBackup(backup()) as { notes: unknown[] }).notes).toEqual([])
    const note = {
      id: 'n1',
      kind: 'sticky',
      title: '',
      body: 'Hi',
      color: '#ffd54f',
      pinned: false,
      taskId: null,
      eventId: null,
      order: 1,
      createdAt: '2026-10-03T09:00:00.000Z',
      updatedAt: '2026-10-03T09:00:00.000Z',
      deletedAt: null
    }
    expect((readBackup(backup({ notes: [note] })) as { notes: unknown[] }).notes).toEqual([note])
    expect(readBackup(backup({ notes: [{ ...note, kind: 'board' }] }))).toBe('This backup is damaged.')
    expect(readBackup(backup({ notes: [{ ...note, body: 5 }] }))).toBe('This backup is damaged.')
    expect(readBackup(backup({ notes: 'nope' }))).toBe('This backup is damaged.')
    // What the server would refuse, so it could never sync.
    expect(readBackup(backup({ notes: [{ ...note, color: 'red' }] }))).toBe('This backup is damaged.')
    expect(readBackup(backup({ notes: [{ ...note, taskId: 5 }] }))).toBe('This backup is damaged.')
    expect(readBackup(backup({ notes: [{ ...note, title: 'x'.repeat(201) }] }))).toBe('This backup is damaged.')
  })
})

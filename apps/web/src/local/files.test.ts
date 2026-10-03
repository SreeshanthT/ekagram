import { describe, expect, it } from 'vitest'
import { readBackup } from './files'

const backup = (overrides: object = {}) =>
  JSON.stringify({
    format: 'ekagram-backup',
    version: 1,
    exportedAt: '2026-10-03T09:00:00.000Z',
    tasks: [{ id: 't1', updatedAt: '2026-10-03T09:00:00.000Z', deletedAt: null }],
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
})

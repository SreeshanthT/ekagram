import { describe, expect, it } from 'vitest'
import { resolveConflict } from './syncEngine'
import type { RemoteCalendarEvent } from './googleApi'

function makeRemote(overrides: Partial<RemoteCalendarEvent> = {}): RemoteCalendarEvent {
  return {
    id: 'evt-1',
    title: 'Task',
    notes: '',
    dueDate: '2026-01-14',
    updated: '2026-01-14T10:00:00.000Z',
    deleted: false,
    ...overrides
  }
}

function makeLocal(overrides: Partial<{ title: string; notes?: string; dueDate: string; updatedAt: string }> = {}) {
  return {
    title: 'Task',
    notes: '',
    dueDate: '2026-01-14',
    updatedAt: '2026-01-14T10:00:00.000Z',
    ...overrides
  }
}

describe('resolveConflict', () => {
  it('is a noop when local and remote content already match', () => {
    expect(resolveConflict(makeLocal(), makeRemote())).toBe('noop')
  })

  it('pulls when the remote event was cancelled, even if the local edit is newer', () => {
    const local = makeLocal({ updatedAt: '2026-01-14T12:00:00.000Z' })
    const remote = makeRemote({ deleted: true, updated: '2026-01-14T09:00:00.000Z' })
    expect(resolveConflict(local, remote)).toBe('pull')
  })

  it('pulls when the remote change happened after the local edit', () => {
    const local = makeLocal({ title: 'Old title', updatedAt: '2026-01-14T09:00:00.000Z' })
    const remote = makeRemote({ title: 'New title', updated: '2026-01-14T12:00:00.000Z' })
    expect(resolveConflict(local, remote)).toBe('pull')
  })

  it('pushes when the local edit happened after the remote change', () => {
    const local = makeLocal({ title: 'New title', updatedAt: '2026-01-14T12:00:00.000Z' })
    const remote = makeRemote({ title: 'Old title', updated: '2026-01-14T09:00:00.000Z' })
    expect(resolveConflict(local, remote)).toBe('push')
  })

  it('pushes on an exact timestamp tie (local wins ties by default)', () => {
    const local = makeLocal({ title: 'New title', updatedAt: '2026-01-14T10:00:00.000Z' })
    const remote = makeRemote({ title: 'Old title', updated: '2026-01-14T10:00:00.000Z' })
    expect(resolveConflict(local, remote)).toBe('push')
  })

  it('treats a missing local notes field as equivalent to an empty remote description', () => {
    const local = makeLocal({ notes: undefined })
    const remote = makeRemote({ notes: '' })
    expect(resolveConflict(local, remote)).toBe('noop')
  })
})

import { describe, expect, it } from 'vitest'
import { formatRoute, parseRoute, type Route } from './routes'

describe('routes', () => {
  it.each<[Route, string]>([
    [{ screen: 'timer' }, '/'],
    [{ screen: 'tasks', list: { group: 'today' } }, '/tasks'],
    [{ screen: 'tasks', list: { group: 'thisWeek' } }, '/tasks/week'],
    [{ screen: 'tasks', list: { group: 'completed' } }, '/tasks/completed'],
    [{ screen: 'tasks', list: { project: 'p-1' }, task: 't_9' }, '/tasks/project/p-1?task=t_9'],
    [{ screen: 'tasks', list: { filter: 'f1' } }, '/tasks/filter/f1'],
    [{ screen: 'calendar' }, '/calendar'],
    [{ screen: 'calendar', view: 'week', date: '2026-10-12' }, '/calendar/week/2026-10-12'],
    [
      { screen: 'calendar', view: 'day', date: '2026-10-12', event: 'e1', at: '2026-10-12T09:00' },
      '/calendar/day/2026-10-12?event=e1&at=2026-10-12T09%3A00'
    ],
    [{ screen: 'notes' }, '/notes'],
    [{ screen: 'notes', view: 'pinned', note: 'n1' }, '/notes/pinned?note=n1'],
    [{ screen: 'stats', granularity: 'week' }, '/stats/week'],
    [{ screen: 'settings', category: 'account' }, '/settings/account']
  ])('%j ⇄ %s', (route, path) => {
    expect(formatRoute(route)).toBe(path)
    expect(parseRoute(path)).toEqual(route)
  })

  it('falls back to the nearest place it knows', () => {
    expect(parseRoute('/nowhere')).toEqual({ screen: 'timer' })
    expect(parseRoute('/tasks/nope')).toEqual({ screen: 'tasks', list: { group: 'today' } })
    expect(parseRoute('/tasks/project')).toEqual({ screen: 'tasks', list: { group: 'today' } })
    expect(parseRoute('/calendar/year/2026-10-12')).toEqual({ screen: 'calendar' })
    expect(parseRoute('/calendar/week/not-a-date')).toEqual({ screen: 'calendar', view: 'week' })
    expect(parseRoute('/notes/all?note=n1')).toEqual({ screen: 'notes', note: 'n1' })
    expect(parseRoute('/settings/secret')).toEqual({ screen: 'settings' })
    expect(parseRoute('/stats/year')).toEqual({ screen: 'stats' })
  })

  it('takes only ids that look like ids, and an occurrence only with its event', () => {
    expect(parseRoute('/tasks?task=../../etc')).toEqual({ screen: 'tasks', list: { group: 'today' } })
    expect(parseRoute('/tasks/project/%2E%2E%2Fx')).toEqual({ screen: 'tasks', list: { group: 'today' } })
    expect(parseRoute('/calendar/week?at=2026-10-12T09:00')).toEqual({ screen: 'calendar', view: 'week' })
    expect(parseRoute('/calendar?event=e1&at=tomorrow')).toEqual({ screen: 'calendar', event: 'e1' })
    expect(parseRoute('/tasks/%E0%A4%A')).toEqual({ screen: 'tasks', list: { group: 'today' } })
    // Names every object has aren't task groups.
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(parseRoute(`/tasks/${name}`)).toEqual({ screen: 'tasks', list: { group: 'today' } })
    }
  })
})

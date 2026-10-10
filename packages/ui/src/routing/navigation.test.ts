import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  closeTo,
  configureNavigation,
  hashNavigation,
  navigate,
  readRoute,
  useRoute,
  type Navigation
} from './navigation'

/** A history in memory, standing in for a browser's. */
function memoryNavigation(start = '/') {
  const entries = [start]
  const states: (string | null)[] = [null]
  let index = 0
  const listeners = new Set<() => void>()
  const nav: Navigation & { entries: string[]; back(): void; visit(path: string): void } = {
    entries,
    current: () => entries[index],
    go(path, replace, from) {
      if (replace) entries[index] = path
      else {
        entries.splice(index + 1)
        states.splice(index + 1)
        entries.push(path)
        states.push(from ?? null)
        index++
      }
    },
    openedFrom: () => states[index],
    subscribe(onChange) {
      listeners.add(onChange)
      return () => listeners.delete(onChange)
    },
    back() {
      index--
      listeners.forEach((l) => l())
    },
    visit(path) {
      entries.splice(index + 1)
      states.splice(index + 1)
      entries.push(path)
      states.push(null)
      index++
      listeners.forEach((l) => l())
    }
  }
  return nav
}

let stop: () => void = () => {}
afterEach(() => {
  stop()
  configureNavigation(hashNavigation)
})

describe('moving around the app', () => {
  let nav: ReturnType<typeof memoryNavigation>
  beforeEach(() => {
    nav = memoryNavigation('/tasks/week?task=t1')
    configureNavigation(nav)
    useRoute.setState({ route: { screen: 'timer' } })
  })

  it('starts where the URL says, and keeps up with Back', () => {
    stop = useRoute.getState().start()
    expect(useRoute.getState().route).toEqual({ screen: 'tasks', list: { group: 'thisWeek' }, task: 't1' })
    navigate({ screen: 'notes', view: 'pinned' })
    expect(nav.entries).toEqual(['/tasks/week?task=t1', '/notes/pinned'])
    nav.back()
    expect(useRoute.getState().route).toMatchObject({ screen: 'tasks', task: 't1' })
  })

  it('replaces when asked, and does nothing going where it is', () => {
    stop = useRoute.getState().start()
    navigate({ screen: 'tasks', list: { group: 'thisWeek' } }, { replace: true })
    expect(nav.entries).toEqual(['/tasks/week'])
    navigate({ screen: 'tasks', list: { group: 'thisWeek' } })
    expect(nav.entries).toEqual(['/tasks/week'])
  })

  it('closes an item it opened by going Back, so history holds each place once', () => {
    nav = memoryNavigation('/tasks/week')
    configureNavigation(nav)
    stop = useRoute.getState().start()
    navigate({ screen: 'tasks', list: { group: 'thisWeek' }, task: 't1' })
    closeTo({ screen: 'tasks', list: { group: 'thisWeek' } })
    expect(nav.current()).toBe('/tasks/week')
    expect(nav.entries.indexOf('/tasks/week')).toBe(0)
    // Opened from a link (nothing to go back to): it closes in place.
    nav.visit('/tasks/week?task=t2')
    closeTo({ screen: 'tasks', list: { group: 'thisWeek' } })
    expect(nav.current()).toBe('/tasks/week')
    expect(useRoute.getState().route).toEqual({ screen: 'tasks', list: { group: 'thisWeek' } })
  })

  it('leaves pages that aren’t the app alone (a link out to sign-in, say)', () => {
    stop = useRoute.getState().start()
    const outside = { ...nav, current: () => null }
    configureNavigation(outside)
    nav.visit('/sign-in')
    expect(nav.current()).toBe('/sign-in')
  })

  it('reads the URL for the first render, before following it', () => {
    expect(readRoute()).toEqual({ screen: 'tasks', list: { group: 'thisWeek' }, task: 't1' })
  })

  it('writes a partial or mistyped URL back as where it landed', () => {
    nav = memoryNavigation('/tasks/nope?task=../x')
    configureNavigation(nav)
    stop = useRoute.getState().start()
    expect(nav.entries).toEqual(['/tasks'])
    nav.visit('/elsewhere')
    expect(useRoute.getState().route).toEqual({ screen: 'timer' })
    expect(nav.current()).toBe('/')
  })
})

describe('the hash (the desktop)', () => {
  it('keeps the place after the page’s own path', () => {
    // A window's location and history, as much as the hash uses.
    const location = { pathname: '/index.html', search: '', hash: '' }
    const setUrl = (url: string) => {
      const [, hash = ''] = url.split('#')
      location.hash = hash ? `#${hash}` : ''
    }
    vi.stubGlobal('window', {
      location,
      history: {
        state: null as unknown,
        pushState(state: unknown, _t: string, url: string) {
          this.state = state
          setUrl(url)
        },
        replaceState: (_s: unknown, _t: string, url: string) => setUrl(url)
      }
    })
    try {
      expect(hashNavigation.current()).toBe('/')
      hashNavigation.go('/calendar/week/2026-10-12', false)
      expect(location.hash).toBe('#/calendar/week/2026-10-12')
      expect(hashNavigation.current()).toBe('/calendar/week/2026-10-12')
      hashNavigation.go('/notes', true)
      expect(hashNavigation.current()).toBe('/notes')
      expect(location.pathname).toBe('/index.html')
      hashNavigation.go('/notes?note=n1', false, '/notes')
      expect(hashNavigation.openedFrom()).toBe('/notes')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

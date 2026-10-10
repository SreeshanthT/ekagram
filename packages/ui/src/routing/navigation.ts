import { create } from 'zustand'
import { formatRoute, parseRoute, type Route } from './routes'

// Moving around the app (#235): the route is the URL, so a refresh, Back and Forward, and a link land
// in the same place. The UI only knows "the current path" and "go to a path"; each app says how. The
// web app's own router (paths), or by default the URL's hash: the desktop loads its pages from files,
// where only the hash survives a reload.

export interface Navigation {
  /** The current path with its query, e.g. "/tasks/week?task=…"; null while the page is somewhere
   *  that isn't the app (the web site's own pages: sign-in, privacy, …), which it leaves alone. */
  current(): string | null
  /** Goes to `path`; a new entry remembers the path it was opened from (`from`), in its history entry
   *  so it survives a reload. */
  go(path: string, replace: boolean, from?: string): void
  /** The path the current entry was opened from, if it was opened with `go`. */
  openedFrom(): string | null
  /** One step back in history. */
  back(): void
  /** Calls back whenever the place changes outside `go` (Back, Forward, a typed URL). */
  subscribe(onChange: () => void): () => void
}

/** The URL's hash ("#/tasks/week"): what the desktop uses. */
export const hashNavigation: Navigation = {
  current: () => window.location.hash.replace(/^#/, '') || '/',
  go(path, replace, from) {
    const url = `${window.location.pathname}${window.location.search}#${path}`
    // A replaced entry is a new place, not one opened from anywhere.
    if (replace) window.history.replaceState(null, '', url)
    else window.history.pushState({ from }, '', url)
  },
  openedFrom: () => (window.history.state as { from?: string } | null)?.from ?? null,
  back: () => window.history.back(),
  subscribe(onChange) {
    window.addEventListener('popstate', onChange)
    window.addEventListener('hashchange', onChange)
    return () => {
      window.removeEventListener('popstate', onChange)
      window.removeEventListener('hashchange', onChange)
    }
  }
}

let navigation: Navigation = hashNavigation

/** How this app moves between places (before the app renders); the URL's hash by default. */
export function configureNavigation(next: Navigation): void {
  navigation = next
}

interface RouteStore {
  route: Route
  /** Goes to a place: a new entry in history, or (`replace`) in place of this one. Going where it
   *  already is does nothing. */
  navigate: (route: Route, options?: { replace?: boolean }) => void
  /** Leaves an open item for `route`: Back, when that's where it was opened from (so history doesn't
   *  hold the same place twice), otherwise in place. */
  closeTo: (route: Route) => void
  /** Follows the URL (for the app's lifetime): reads it, writes it back canonical, and keeps up with
   *  Back and Forward. */
  start: () => () => void
}

export const useRoute = create<RouteStore>((set, get) => ({
  route: { screen: 'timer' },

  navigate: (route, { replace = false } = {}) => {
    const path = formatRoute(route)
    const from = navigation.current()
    if (path === formatRoute(get().route) && path === from) return
    set({ route })
    navigation.go(path, replace, replace || from === null ? undefined : from)
  },

  closeTo: (route) => {
    const path = formatRoute(route)
    if (navigation.openedFrom() === path) {
      set({ route })
      navigation.back()
    } else get().navigate(route, { replace: true })
  },

  start: () => {
    const follow = () => {
      const current = navigation.current()
      // On a page of the site that isn't the app (it's leaving, say for sign-in): not the app's to fix.
      if (current === null) return
      const route = parseRoute(current)
      const canonical = formatRoute(route)
      // An old, mistyped or partial link: the address shows where it actually landed.
      if (canonical !== current) navigation.go(canonical, true)
      if (canonical !== formatRoute(get().route)) set({ route })
    }
    follow()
    return navigation.subscribe(follow)
  }
}))

/** The place the URL names, read once: for the first render, so a link or a reload doesn't show
 *  the timer first. `start` then follows it. */
export function readRoute(): Route {
  const current = navigation.current()
  return current === null ? useRoute.getState().route : parseRoute(current)
}

/** Leaves an open item (outside React). */
export const closeTo = (route: Route) => useRoute.getState().closeTo(route)

/** Navigates (outside React). */
export const navigate = (route: Route, options?: { replace?: boolean }) => useRoute.getState().navigate(route, options)

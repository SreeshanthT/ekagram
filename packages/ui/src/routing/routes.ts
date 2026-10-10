import type { TaskGroup } from '@ekagram/contract'
import type { StatsGranularity } from '@ekagram/core'

// Where the app is (#235), as a URL: the screen, its view and the item open in it, so a refresh, Back
// and Forward, and a shared link all land in the same place. The open item is always a query
// parameter. Passing dialogs (the assistant, quick capture, confirmations, a new event's draft) are
// never in it.
//
//   /                                   the timer
//   /tasks, /tasks/tomorrow, …          a task group (Today without one)
//   /tasks/project/:id, /tasks/filter/:id
//   …?task=:id                          that task's form
//   /calendar/:view/:date               e.g. /calendar/week/2026-10-12
//   …?event=:id&at=:occurrenceStart     that event (occurrence) open
//   /notes, /notes/pinned, …?note=:id
//   /stats/:granularity
//   /settings/:category

export const CALENDAR_VIEWS = ['month', 'week', 'day', 'agenda'] as const
export type RouteCalendarView = (typeof CALENDAR_VIEWS)[number]
export const NOTE_VIEWS = ['all', 'pinned', 'linked', 'sticky'] as const
export type RouteNoteView = (typeof NOTE_VIEWS)[number]
export const STATS_GRANULARITIES = ['day', 'week', 'month'] as const satisfies readonly StatsGranularity[]
export const SETTINGS_CATEGORIES = ['general', 'timer', 'sounds', 'account', 'data'] as const
export type SettingsCategory = (typeof SETTINGS_CATEGORIES)[number]

/** Task groups as they read in a URL ("week", not "thisWeek"). */
const GROUP_SLUGS: Record<TaskGroup, string> = {
  today: 'today',
  tomorrow: 'tomorrow',
  thisWeek: 'week',
  planned: 'planned',
  completed: 'completed',
  all: 'all'
}
const GROUP_OF_SLUG = Object.fromEntries(Object.entries(GROUP_SLUGS).map(([g, s]) => [s, g])) as Record<
  string,
  TaskGroup
>

export type TaskList = { group: TaskGroup } | { project: string } | { filter: string }

export type Route =
  | { screen: 'timer' }
  | { screen: 'tasks'; list: TaskList; task?: string }
  | { screen: 'calendar'; view?: RouteCalendarView; date?: string; event?: string; at?: string }
  | { screen: 'notes'; view?: RouteNoteView; note?: string }
  | { screen: 'stats'; granularity?: StatsGranularity }
  | { screen: 'settings'; category?: SettingsCategory }

export type Screen = Route['screen']

/** Where each screen opens by default (from the rail). */
export const SCREEN_HOME: Record<Screen, Route> = {
  timer: { screen: 'timer' },
  tasks: { screen: 'tasks', list: { group: 'today' } },
  calendar: { screen: 'calendar' },
  notes: { screen: 'notes' },
  stats: { screen: 'stats' },
  settings: { screen: 'settings' }
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
/** An id as it may appear in a URL: what the app's ids look like, nothing that could be a path. */
const ID = /^[A-Za-z0-9_-]{1,200}$/
/** An occurrence's start, as events name them (a date, or a local date and time). */
const OCCURRENCE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/

const isIn = <T extends string>(list: readonly T[], value: string | undefined): value is T =>
  value !== undefined && (list as readonly string[]).includes(value)
const id = (value: string | null | undefined) => (value && ID.test(value) ? value : undefined)

/** The path (with its query) for a route: the one way each place is written. */
export function formatRoute(route: Route): string {
  const query = new URLSearchParams()
  let path: string
  switch (route.screen) {
    case 'timer':
      return '/'
    case 'tasks': {
      const { list } = route
      path =
        'project' in list
          ? `/tasks/project/${encodeURIComponent(list.project)}`
          : 'filter' in list
            ? `/tasks/filter/${encodeURIComponent(list.filter)}`
            : list.group === 'today'
              ? '/tasks'
              : `/tasks/${GROUP_SLUGS[list.group]}`
      if (route.task) query.set('task', route.task)
      break
    }
    case 'calendar':
      path = route.view ? `/calendar/${route.view}${route.date ? `/${route.date}` : ''}` : '/calendar'
      if (route.event) query.set('event', route.event)
      if (route.event && route.at) query.set('at', route.at)
      break
    case 'notes':
      path = route.view && route.view !== 'all' ? `/notes/${route.view}` : '/notes'
      if (route.note) query.set('note', route.note)
      break
    case 'stats':
      path = route.granularity ? `/stats/${route.granularity}` : '/stats'
      break
    case 'settings':
      path = route.category ? `/settings/${route.category}` : '/settings'
      break
  }
  const search = query.toString()
  return search ? `${path}?${search}` : path
}

/**
 * The route a path (with its query) names. Lenient: anything it doesn't know falls back to the
 * nearest place it does (an unknown screen to the timer, an unknown view to the screen's default), so
 * an old or mistyped link still opens the app; formatting the result gives the canonical URL.
 */
export function parseRoute(pathWithQuery: string): Route {
  const [rawPath, rawQuery = ''] = pathWithQuery.split('?', 2)
  const parts = rawPath
    .split('/')
    .filter(Boolean)
    .map((p) => {
      try {
        return decodeURIComponent(p)
      } catch {
        return ''
      }
    })
  const query = new URLSearchParams(rawQuery.split('#')[0])
  const [screen, a, b] = parts
  switch (screen) {
    case 'tasks': {
      const task = id(query.get('task'))
      let list: TaskList = { group: 'today' }
      if (a === 'project' && id(b)) list = { project: b! }
      else if (a === 'filter' && id(b)) list = { filter: b! }
      else if (a && GROUP_OF_SLUG[a]) list = { group: GROUP_OF_SLUG[a] }
      return { screen: 'tasks', list, ...(task ? { task } : {}) }
    }
    case 'calendar': {
      const view = isIn(CALENDAR_VIEWS, a) ? a : undefined
      const date = view && b && ISO_DATE.test(b) && !Number.isNaN(Date.parse(b)) ? b : undefined
      const event = id(query.get('event'))
      const at = query.get('at') ?? undefined
      return {
        screen: 'calendar',
        ...(view ? { view } : {}),
        ...(date ? { date } : {}),
        ...(event ? { event } : {}),
        ...(event && at && OCCURRENCE.test(at) ? { at } : {})
      }
    }
    case 'notes': {
      const view = isIn(NOTE_VIEWS, a) && a !== 'all' ? a : undefined
      const note = id(query.get('note'))
      return { screen: 'notes', ...(view ? { view } : {}), ...(note ? { note } : {}) }
    }
    case 'stats':
      return { screen: 'stats', ...(isIn(STATS_GRANULARITIES, a) ? { granularity: a } : {}) }
    case 'settings':
      return { screen: 'settings', ...(isIn(SETTINGS_CATEGORIES, a) ? { category: a } : {}) }
    default:
      return { screen: 'timer' }
  }
}

/** Whether two routes are the same place. */
export const sameRoute = (a: Route, b: Route) => formatRoute(a) === formatRoute(b)

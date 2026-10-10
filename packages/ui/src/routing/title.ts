import type { TFunction } from 'i18next'
import type { Route } from './routes'

/** The window's title for a place: the screen, then its view ("Tasks · This week — Ekagram"). */
export function routeTitle(route: Route, t: TFunction): string {
  const app = 'Ekagram'
  const parts: string[] = []
  switch (route.screen) {
    case 'timer':
      return app
    case 'tasks':
      parts.push(t('app.rail.tasks'))
      if ('group' in route.list) parts.push(t(`todo.groupLabel.${route.list.group}`))
      break
    case 'calendar':
      parts.push(t('app.rail.calendar'))
      if (route.view) parts.push(t(`calendar.view.${route.view}`))
      break
    case 'notes':
      parts.push(t('app.rail.notes'))
      break
    case 'stats':
      parts.push(t('app.rail.stats'))
      break
    case 'settings':
      parts.push(t('app.rail.settings'))
      break
  }
  return `${parts.join(' · ')} — ${app}`
}

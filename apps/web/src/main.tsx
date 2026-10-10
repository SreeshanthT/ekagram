import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router/dom'
// Translations and the theme only: the app's screens load with the pages that use them.
import '@ekagram/ui/i18n'
import '@ekagram/ui/styles/theme.css'
import './web.css'
import { router } from './router'
import { UpdatePrompt } from './components/UpdatePrompt'
import { removeStaleServiceWorkers } from './devServiceWorker'
import { configureNavigation } from '@ekagram/ui/navigation'

if (import.meta.env.DEV) void removeStaleServiceWorkers().catch(() => {})

// The app's places are this site's paths (#235): /tasks/week, /notes?note=…, through the router.
configureNavigation({
  current: () => `${router.state.location.pathname}${router.state.location.search}`,
  go: (path, replace, from) => void router.navigate(path, { replace, ...(from ? { state: { from } } : {}) }),
  openedFrom: () => (router.state.location.state as { from?: string } | null)?.from ?? null,
  back: () => void router.navigate(-1),
  subscribe: (onChange) => router.subscribe(() => onChange())
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
    <UpdatePrompt />
  </StrictMode>
)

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

if (import.meta.env.DEV) void removeStaleServiceWorkers().catch(() => {})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
    <UpdatePrompt />
  </StrictMode>
)

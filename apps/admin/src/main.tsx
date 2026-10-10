import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
// The app's design tokens (colours, radii), so admin looks like Ekagram: styles only, no app code.
import '@ekagram/ui/styles/theme.css'
import './admin.css'
import { App } from './App'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>
)

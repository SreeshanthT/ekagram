import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App, configurePlatform } from '@ekagram/ui'
import '@ekagram/ui/styles/global.css'
import { electronAdapter } from './electronAdapter'

configurePlatform(electronAdapter)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { StickyApp, configurePlatform } from '@ekagram/ui'
import { electronAdapter } from './electronAdapter'

configurePlatform(electronAdapter)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StickyApp />
  </StrictMode>
)

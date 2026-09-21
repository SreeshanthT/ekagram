import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { FocusApp } from './FocusApp'
import './i18n'
import './styles/theme.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <FocusApp />
  </StrictMode>
)

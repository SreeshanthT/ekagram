// Initializes i18next as a side effect, so every app that renders this UI gets translations.
import './i18n'

export { App } from './App'
export { FocusApp } from './FocusApp'
export { MiniApp } from './MiniApp'
export { StickyApp } from './StickyApp'
export { CaptureApp } from './CaptureApp'
export { configurePlatform, type PlatformApi, type PlatformCapabilities } from './platform'
export { configureNavigation, type Navigation } from './routing/navigation'

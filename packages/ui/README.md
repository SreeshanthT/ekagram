# @ekagram/ui

The React UI shared by the Ekagram desktop and web apps: screens (timer, tasks, stats, settings, onboarding), the mini and focus windows, Zustand stores, hooks, i18n, and the bundled sounds and backgrounds.

## Using it in an app

The UI never talks to Electron, HTTP or storage directly. It goes through `PlatformApi`, which each app implements and registers once, before rendering:

```tsx
import { App, configurePlatform } from '@ekagram/ui'
import '@ekagram/ui/styles/global.css' // mini/focus windows use theme.css
import { myAdapter } from './myAdapter'

configurePlatform(myAdapter)
createRoot(document.getElementById('root')!).render(<App />)
```

Importing the package also initializes i18n.

## Capabilities

`PlatformApi.capabilities` declares which platform-specific features exist. The UI hides the controls for anything that's `false`, so an adapter never has to fake a feature:

| Flag              | Controls                                                |
| ----------------- | ------------------------------------------------------- |
| `windows`         | "Fullscreen" quick action (separate focus/mini windows) |
| `globalShortcuts` | Shortcut hints on the timer buttons                     |
| `fileBackup`      | Settings → Data (backup/restore)                        |
| `dataExport`      | Settings → Export (CSV/JSON)                            |

## Rules

- Runtime values from the contract come from `@ekagram/contract/constants`; the main entry is for types only (lint-enforced, as it would pull zod into the bundle).
- Pure logic belongs in `@ekagram/core`, not in components or stores.

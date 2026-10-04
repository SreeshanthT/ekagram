// The app's Windows identity (AppUserModelID): must match electron-builder.yml's appId, which the
// installer's Start-menu shortcut carries, or packaged notifications and taskbar grouping break
// (appId.test.ts checks they agree).
export const APP_ID = 'com.ekagram.app'

/** The windows' taskbar identity in dev, where the app-wide id is electron.exe's (see windowManager). */
export const DEV_WINDOW_APP_ID = 'com.ekagram.app.dev'

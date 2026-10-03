import type { PlatformApi } from '@ekagram/ui'

/** PlatformApi backed by the preload bridge (Electron IPC). Desktop supports every capability. */
export const electronAdapter: PlatformApi = {
  ...window.api,
  windows: {
    ...window.api.windows,
    // The focus view is its own window here: closing it closes the window.
    closeFocus: async () => window.close()
  },
  capabilities: {
    windows: true,
    focusMode: true,
    browser: false,
    globalShortcuts: true,
    fileBackup: true,
    dataExport: true,
    accounts: true,
    signOutKeepsData: true
  }
}

import type { PlatformApi } from '@ekagram/ui'

/** PlatformApi backed by the preload bridge (Electron IPC). Desktop supports every capability. */
export const electronAdapter: PlatformApi = {
  ...window.api,
  capabilities: {
    windows: true,
    globalShortcuts: true,
    fileBackup: true,
    dataExport: true,
    accounts: true,
    signOutKeepsData: true
  }
}

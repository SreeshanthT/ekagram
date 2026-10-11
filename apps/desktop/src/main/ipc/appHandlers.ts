import { readAnnouncements, readRemoteConfig } from '@ekagram/contract/constants'
import { app, ipcMain } from 'electron'
import { API_URL, accountService } from '../account'

/** Which app this is, the server's remote config (#159) and announcements (#160), for the renderer. */
export function registerAppHandlers(): void {
  ipcMain.handle('app:info', () => ({ platform: 'desktop' as const, version: app.getVersion() }))
  ipcMain.handle('app:remoteConfig', async () => {
    try {
      const res = await fetch(`${API_URL}/config`, { signal: AbortSignal.timeout(10_000) })
      return res.ok ? readRemoteConfig(await res.json()) : null
    } catch {
      return null
    }
  })
  ipcMain.handle('app:announcements', async () => {
    // Signed in: as the account, so they're narrowed to its plan. The token stays in this process.
    const token = accountService().sessionToken()
    try {
      const res = await fetch(`${API_URL}/announcements?platform=desktop`, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
        signal: AbortSignal.timeout(10_000)
      })
      return res.ok ? readAnnouncements(await res.json()) : null
    } catch {
      return null
    }
  })
}

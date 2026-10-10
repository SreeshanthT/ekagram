import { readRemoteConfig } from '@ekagram/contract/constants'
import { app, ipcMain } from 'electron'
import { API_URL } from '../account'

/** Which app this is and the server's remote config (#159), for the renderer. */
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
}

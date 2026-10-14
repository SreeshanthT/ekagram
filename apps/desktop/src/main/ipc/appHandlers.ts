import { CATALOG_PARTS, readAnnouncements, readRemoteConfig, type CatalogPart } from '@ekagram/contract/constants'
import { join } from 'node:path'
import { app, ipcMain } from 'electron'
import { API_URL, accountService } from '../account'
import { createCatalog } from '../catalog'

const isPart = (part: string): part is CatalogPart => (CATALOG_PARTS as readonly string[]).includes(part)

/** Which app this is, the server's remote config (#159), announcements (#160) and content catalog
 *  (#156), for the renderer. */
export function registerAppHandlers(): void {
  const catalog = createCatalog({
    dir: join(app.getPath('userData'), 'catalog'),
    apiUrl: API_URL,
    token: () => accountService().sessionToken()
  })
  ipcMain.handle('catalog:list', () => catalog.list())
  ipcMain.handle('catalog:file', (_event, id: unknown, part: unknown) =>
    typeof id === 'string' && (part === undefined || (typeof part === 'string' && isPart(part)))
      ? catalog.file(id, part)
      : { ok: false, reason: 'stale' }
  )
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

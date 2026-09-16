import { app, dialog } from 'electron'
import { autoUpdater } from 'electron-updater'
import { log } from './logger'

/** Basic check-on-startup / download / notify-and-install flow, backed by the GitHub publish
 *  config in electron-builder.yml and the latest.yml/latest-mac.yml feed files release.yml
 *  already produces. A no-op outside a packaged build - checkForUpdates() has nothing to check
 *  against in dev (no app-update.yml), so there's nothing useful to do there. */
export function initAutoUpdater(): void {
  if (!app.isPackaged) return

  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('error', (err) => {
    log.warn('Auto-update failed:', err)
  })

  autoUpdater.on('update-downloaded', (info) => {
    const choice = dialog.showMessageBoxSync({
      type: 'info',
      title: 'Update ready',
      message: `Ekagram ${info.version} has been downloaded.`,
      detail: 'Restart now to apply it, or it will install automatically the next time you quit.',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1
    })
    if (choice === 0) autoUpdater.quitAndInstall()
  })

  autoUpdater.checkForUpdates().catch((err: unknown) => {
    log.warn('Auto-update check failed:', err)
  })
}

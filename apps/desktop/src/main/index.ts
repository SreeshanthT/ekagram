import { app, BrowserWindow, crashReporter, dialog } from 'electron'
import { electronApp, optimizer } from '@electron-toolkit/utils'
import { APP_ID } from './appId'
import { createMainWindow } from './windowManager'
import { initDb } from './db'
import { timerEngine } from './timerEngine'
import { initLogger, log } from './logger'
import { registerTaskHandlers } from './ipc/taskHandlers'
import { registerSettingsHandlers } from './ipc/settingsHandlers'
import { registerTimerHandlers } from './ipc/timerHandlers'
import { registerSessionHandlers } from './ipc/sessionHandlers'
import { registerWindowHandlers } from './ipc/windowHandlers'
import { registerProjectHandlers } from './ipc/projectHandlers'
import { registerFilterHandlers } from './ipc/filterHandlers'
import { registerNoteHandlers } from './ipc/noteHandlers'
import { registerEventHandlers } from './ipc/eventHandlers'
import { registerBackupHandlers } from './ipc/backupHandlers'
import { registerExportHandlers } from './ipc/exportHandlers'
import { registerOnboardingHandlers } from './ipc/onboardingHandlers'
import { registerAccountHandlers } from './ipc/accountHandlers'
import { registerAppHandlers } from './ipc/appHandlers'
import { accountService } from './account'
import { createTray } from './tray'
import { registerGlobalShortcuts, unregisterGlobalShortcuts } from './globalShortcuts'
import { initAutoUpdater } from './autoUpdate'
import { startReminders, stopReminders } from './reminders'

// As early as possible, before anything else can fail: persisted logging (so field failures are
// diagnosable after the fact, not just visible in a terminal that's rarely attached in
// production) plus local-only native crash dumps (no upload server - just written to disk).
initLogger()
crashReporter.start({ uploadToServer: false })

app.whenReady().then(async () => {
  electronApp.setAppUserModelId(APP_ID)

  app.on('browser-window-created', (_event, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  try {
    await initDb()
    timerEngine.init()

    registerTaskHandlers()
    registerSettingsHandlers()
    registerSessionHandlers()
    registerTimerHandlers()
    registerWindowHandlers()
    registerProjectHandlers()
    registerFilterHandlers()
    registerNoteHandlers()
    registerEventHandlers()
    registerBackupHandlers()
    registerExportHandlers()
    registerOnboardingHandlers()
    registerAccountHandlers()
    registerAppHandlers()

    createMainWindow()
    // After the window exists, so its first status broadcast has somewhere to go.
    accountService().init()
    createTray()
    registerGlobalShortcuts()
    startReminders()
    initAutoUpdater()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
    })
  } catch (error) {
    log.error('Ekagram failed to start:', error)
    dialog.showErrorBox('Ekagram failed to start', error instanceof Error ? error.message : String(error))
    app.quit()
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('will-quit', () => {
  unregisterGlobalShortcuts()
  stopReminders()
  accountService().shutdown()
})

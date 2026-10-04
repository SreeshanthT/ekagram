import { app, BrowserWindow, crashReporter, dialog } from 'electron'
import { is, optimizer } from '@electron-toolkit/utils'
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
  // Windows groups the windows on the taskbar by this id, and draws the button with the icon of what
  // the id belongs to. In dev, electronApp.setAppUserModelId uses electron.exe's path, so the button
  // showed Electron's logo; an id of Ekagram's own lets the windows' Ekagram icon show instead.
  if (process.platform === 'win32') app.setAppUserModelId(is.dev ? 'com.ekagram.app.dev' : 'com.ekagram.app')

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

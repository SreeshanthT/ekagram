import { ipcMain } from 'electron'
import { timerEngine } from '../timerEngine'
import { broadcast, openFocusWindow } from '../windowManager'
import { notifyPhaseComplete } from '../notifications'
import { getSettings } from '../db'
import { timerSchemas } from './validation'

export function registerTimerHandlers(): void {
  timerEngine.onTick((state) => broadcast('timer:tick', state))
  timerEngine.onSessionComplete((event) => {
    broadcast('timer:sessionComplete', event)
    notifyPhaseComplete(event)
  })

  ipcMain.handle('timer:getState', () => timerEngine.getState())
  ipcMain.handle('timer:start', (_event, taskId: unknown, eventId: unknown = null) => {
    timerEngine.start(timerSchemas.link.parse(taskId), timerSchemas.link.parse(eventId))
    // The Settings toggle for this defaults off - most users starting a session from the main
    // window don't want it suddenly replaced by the focus window.
    if (getSettings().autoOpenFocusWindow) openFocusWindow()
  })
  ipcMain.handle('timer:pause', () => timerEngine.pause())
  ipcMain.handle('timer:resume', () => timerEngine.resume())
  ipcMain.handle('timer:skip', () => timerEngine.skip())
  ipcMain.handle('timer:reset', () => timerEngine.reset())
}

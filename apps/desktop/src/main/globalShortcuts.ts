import { globalShortcut } from 'electron'
import { timerEngine } from './timerEngine'
import { log } from './logger'
import { openCaptureWindow } from './windowManager'

const TOGGLE_ACCELERATOR = 'CommandOrControl+Alt+P'
const SKIP_ACCELERATOR = 'CommandOrControl+Alt+S'
/** Quick capture (#139): the web app uses the same keys while it's open. */
const CAPTURE_ACCELERATOR = 'CommandOrControl+Alt+N'

function toggleStartPause(): void {
  const state = timerEngine.getState()
  if (state.status === 'idle') timerEngine.start(null)
  else if (state.status === 'running') timerEngine.pause()
  else timerEngine.resume()
}

function skip(): void {
  if (timerEngine.getState().status === 'idle') return
  void timerEngine.skip()
}

function registerOrWarn(accelerator: string, callback: () => void): void {
  const ok = globalShortcut.register(accelerator, callback)
  if (!ok) log.warn(`Failed to register global shortcut "${accelerator}" - likely already bound by another app.`)
}

/** Start/pause/skip the timer, or capture a thought, without focusing any Ekagram window - the app is meant to run
 *  alongside other work. Call unregisterGlobalShortcuts() from 'will-quit', per Electron's own
 *  recommendation, so the OS-level hook doesn't outlive the app. */
export function registerGlobalShortcuts(): void {
  registerOrWarn(TOGGLE_ACCELERATOR, toggleStartPause)
  registerOrWarn(SKIP_ACCELERATOR, skip)
  registerOrWarn(CAPTURE_ACCELERATOR, openCaptureWindow)
}

export function unregisterGlobalShortcuts(): void {
  globalShortcut.unregisterAll()
}

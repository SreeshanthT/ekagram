import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron'
import type { SessionPhase, TimerCountMode, TimerState, TimerStatus } from '@ekagram/contract'
import { timerEngine } from './timerEngine'
import { openCaptureWindow, showMainWindow } from './windowManager'
import icon from '../../resources/icon.png?asset'

const PHASE_LABEL: Record<SessionPhase, string> = {
  work: 'Focus',
  shortBreak: 'Short break',
  longBreak: 'Long break'
}

function formatTime(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60)
  const s = totalSeconds % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function trayTooltip(state: TimerState): string {
  if (state.status === 'idle') return 'Ekagram — idle'
  const statusSuffix = state.status === 'paused' ? ' (paused)' : ''
  return `Ekagram — ${PHASE_LABEL[state.phase]} ${formatTime(state.displaySeconds)}${statusSuffix}`
}

function buildMenu(state: TimerState): Menu {
  const items: MenuItemConstructorOptions[] = [
    { label: 'Show Ekagram', click: showMainWindow },
    { label: 'Quick capture…', accelerator: 'CommandOrControl+Alt+N', click: openCaptureWindow },
    { type: 'separator' }
  ]

  if (state.status === 'idle') {
    items.push({ label: 'Start', click: () => timerEngine.start(null) })
  } else if (state.status === 'running') {
    items.push({ label: 'Pause', click: () => timerEngine.pause() })
  } else {
    items.push({ label: 'Resume', click: () => timerEngine.resume() })
  }

  if (state.status !== 'idle') {
    items.push({ label: state.mode === 'countup' ? 'Finish' : 'Skip', click: () => timerEngine.skip() })
  }

  items.push({ type: 'separator' }, { label: 'Quit', click: () => app.quit() })
  return Menu.buildFromTemplate(items)
}

let tray: Tray | null = null

/** Live phase/countdown at a glance (tooltip everywhere, title text too on macOS's menu bar)
 *  plus a right-click menu for start/pause/resume/skip - an OS-native complement to the
 *  frameless mini widget window, not a replacement for it. */
export function createTray(): void {
  if (tray) return

  const trayIcon = nativeImage.createFromPath(icon).resize({ width: 16, height: 16 })
  tray = new Tray(trayIcon)
  tray.on('click', () => showMainWindow())

  let lastStatus: TimerStatus | null = null
  let lastMode: TimerCountMode | null = null

  const update = (state: TimerState): void => {
    if (!tray) return
    tray.setToolTip(trayTooltip(state))
    tray.setTitle(state.status === 'idle' ? '' : formatTime(state.displaySeconds))
    // Rebuilding the menu is only needed when which items should show has changed - not on
    // every tick, which would just be wasted work each second.
    if (state.status !== lastStatus || state.mode !== lastMode) {
      tray.setContextMenu(buildMenu(state))
      lastStatus = state.status
      lastMode = state.mode
    }
  }

  update(timerEngine.getState())
  timerEngine.onTick(update)
}

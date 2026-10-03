import { ipcMain } from 'electron'
import { idSchema } from '@ekagram/contract'
import { openFocusWindow, openMiniWindow, openStickyWindow } from '../windowManager'

export function registerWindowHandlers(): void {
  ipcMain.handle('windows:openFocus', () => openFocusWindow())
  ipcMain.handle('windows:openMini', () => openMiniWindow())
  ipcMain.handle('windows:openSticky', (_event, noteId: unknown) => openStickyWindow(idSchema.parse(noteId)))
}

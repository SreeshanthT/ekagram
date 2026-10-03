import { join } from 'path'
import { BrowserWindow, shell, type WebContents } from 'electron'
import { is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'

let mainWindow: BrowserWindow | null = null
let focusWindow: BrowserWindow | null = null
let miniWindow: BrowserWindow | null = null

/** Addresses a link in the app (in a note, say) may open, in the user's browser or mail app. */
export const isExternalLink = (url: string): boolean => /^(https?:|mailto:)/i.test(url)

/** Every window stays on the app's own pages: links open outside it, and only web and mail links. */
function guardNavigation(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalLink(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (url === win.webContents.getURL()) return
    event.preventDefault()
    if (isExternalLink(url)) void shell.openExternal(url)
  })
}

function loadPage(win: BrowserWindow, page: string): void {
  guardNavigation(win)
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/${page}`)
  } else {
    win.loadFile(join(__dirname, `../renderer/${page}`))
  }
}

const sharedPreferences = {
  sandbox: false,
  // Already Electron's default, but pinned explicitly: with sandbox deliberately overridden
  // above, leaving these two undeclared would mean the renderer's isolation from Node depends
  // on whatever Electron's default happens to be in a future version, not on anything in code.
  contextIsolation: true,
  nodeIntegration: false,
  // Keep the countdown accurate even when a window is minimized/hidden/unfocused.
  backgroundThrottling: false
}

// Full task/project/settings/backup/timer access - only the main window needs this.
const basePreferences = {
  ...sharedPreferences,
  preload: join(__dirname, '../preload/index.js')
}

// Timer controls + window switching only, nothing else. The focus window (standalone timer view)
// and the mini widget (a 228x68 frameless, always-on-top widget) have no legitimate use for
// task/project/settings/backup access or destructive IPC channels, so they don't get them.
const restrictedPreferences = {
  ...sharedPreferences,
  preload: join(__dirname, '../preload/restricted.js')
}

export function createMainWindow(): BrowserWindow {
  mainWindow = new BrowserWindow({
    width: 1040,
    height: 680,
    minWidth: 760,
    minHeight: 520,
    show: false,
    autoHideMenuBar: true,
    icon,
    webPreferences: basePreferences
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
    if (is.dev) mainWindow?.webContents.openDevTools({ mode: 'detach' })
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  mainWindow.webContents.on('before-input-event', (_event, input) => {
    if (input.key === 'F12') mainWindow?.webContents.toggleDevTools()
  })

  loadPage(mainWindow, 'index.html')
  return mainWindow
}

export function openFocusWindow(): void {
  // The mini widget represents a "minimized" focus session — maximizing it (from anywhere)
  // should restore that same session's window, not leave the mini widget floating alongside a new one.
  // destroy() (not close()) so this happens immediately, not dependent on the close-event lifecycle.
  if (miniWindow && !miniWindow.isDestroyed()) {
    miniWindow.destroy()
  }
  miniWindow = null

  if (focusWindow && !focusWindow.isDestroyed()) {
    focusWindow.focus()
    return
  }
  focusWindow = new BrowserWindow({
    width: 1000,
    height: 650,
    minWidth: 480,
    minHeight: 380,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#000000',
    icon,
    webPreferences: restrictedPreferences
  })

  focusWindow.on('ready-to-show', () => focusWindow?.show())
  focusWindow.on('closed', () => {
    focusWindow = null
  })
  focusWindow.webContents.on('before-input-event', (_event, input) => {
    if (input.key === 'F12') focusWindow?.webContents.toggleDevTools()
  })

  loadPage(focusWindow, 'focus.html')
}

export function openMiniWindow(): void {
  if (focusWindow && !focusWindow.isDestroyed()) {
    focusWindow.destroy()
  }
  focusWindow = null

  if (miniWindow && !miniWindow.isDestroyed()) {
    miniWindow.focus()
    return
  }
  miniWindow = new BrowserWindow({
    width: 228,
    height: 68,
    show: false,
    frame: false,
    alwaysOnTop: true,
    resizable: false,
    fullscreenable: false,
    transparent: true,
    backgroundColor: '#00000000',
    skipTaskbar: true,
    icon,
    webPreferences: restrictedPreferences
  })

  miniWindow.on('ready-to-show', () => miniWindow?.show())
  miniWindow.on('closed', () => {
    miniWindow = null
  })

  loadPage(miniWindow, 'mini.html')
}

/** Sends an event to every currently open window (main, focus, mini) that's listening. */
/** Sends to every window, except `except` (the window that made the change, which knows already). */
export function broadcast(channel: string, payload: unknown, except?: WebContents): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && win.webContents !== except) win.webContents.send(channel, payload)
  }
}

/** Brings the main window to front, (re)creating it first if it was closed. */
export function showMainWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    return
  }
  createMainWindow()
}

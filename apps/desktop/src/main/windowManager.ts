import { join } from 'path'
import { app, BrowserWindow, shell, type WebContents } from 'electron'
import { is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { getNote } from './db'
import { DEV_WINDOW_APP_ID } from './appId'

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

/**
 * In dev on Windows, each window gets a taskbar identity of its own. Windows draws a taskbar button
 * with the icon of what its id belongs to, and dev's app-wide id is electron.exe's (electron-toolkit
 * uses it so notifications work unpackaged), which put Electron's logo on the button. Only the
 * taskbar changes: notifications keep the app-wide id.
 */
function presentOnTaskbar(win: BrowserWindow): void {
  if (is.dev && process.platform === 'win32') win.setAppDetails({ appId: DEV_WINDOW_APP_ID })
}

/**
 * The step a key asks for: Alt+←/→ on Windows and Linux, Cmd+[ / Cmd+] on a Mac (where Option+←/→
 * moves the cursor by word, so it's left alone).
 */
export function historyKey(
  input: { type: string; key: string; alt: boolean; control: boolean; meta: boolean; shift: boolean },
  platform: string
): -1 | 1 | null {
  if (input.type !== 'keyDown' || input.shift) return null
  if (platform === 'darwin') {
    if (!input.meta || input.alt || input.control) return null
    return input.key === '[' ? -1 : input.key === ']' ? 1 : null
  }
  if (!input.alt || input.control || input.meta) return null
  return input.key === 'ArrowLeft' ? -1 : input.key === 'ArrowRight' ? 1 : null
}

/**
 * One step back or forward through a window's history: the app's places (#235), kept in the URL's
 * hash. Only within the page itself, never back to a page before it. Whether it moved.
 */
export function historyStep(win: BrowserWindow | null, step: -1 | 1): boolean {
  const history = win?.webContents.navigationHistory
  if (!history) return false
  const target = history.getActiveIndex() + step
  const current = history.getEntryAtIndex(history.getActiveIndex())
  const next = history.getEntryAtIndex(target)
  const page = (url: string | undefined) => url?.split('#')[0]
  if (!next || page(next.url) !== page(current?.url)) return false
  if (step < 0) history.goBack()
  else history.goForward()
  return true
}

function loadPage(win: BrowserWindow, page: string, query: Record<string, string> = {}): void {
  guardNavigation(win)
  presentOnTaskbar(win)
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    const search = new URLSearchParams(query).toString()
    win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/${page}${search ? `?${search}` : ''}`)
  } else {
    win.loadFile(join(__dirname, `../renderer/${page}`), { query })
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
    // The capture window is kept hidden between uses; it mustn't keep the app running on its own.
    if (captureWindow && !captureWindow.isDestroyed()) captureWindow.destroy()
  })
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'F12') mainWindow?.webContents.toggleDevTools()
    // Back and Forward through the app's places (#235), with each system's own keys.
    const step = historyKey(input, process.platform)
    if (step && historyStep(mainWindow, step)) event.preventDefault()
  })
  // The mouse's back and forward buttons (Windows and Linux).
  mainWindow.on('app-command', (_event, command) => {
    if (command === 'browser-backward') historyStep(mainWindow, -1)
    if (command === 'browser-forward') historyStep(mainWindow, 1)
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

/** A sticky note's color until it has one of its own (the board's first color, packages/ui). */
const DEFAULT_STICKY_COLOR = '#f6d365'

/** A sticky note's window shows that note only: reading, changing and hearing about notes. */
const stickyPreferences = {
  ...sharedPreferences,
  preload: join(__dirname, '../preload/sticky.js')
}

/** Floating sticky notes by note id: one window each. */
const stickyWindows = new Map<string, BrowserWindow>()

/** Floats a sticky note in a small always-on-top window (#138), or brings its window forward. */
export function openStickyWindow(noteId: string): void {
  const note = getNote(noteId)
  if (!note || note.kind !== 'sticky') return
  const open = stickyWindows.get(noteId)
  if (open && !open.isDestroyed()) {
    open.show()
    open.focus()
    return
  }
  const win = new BrowserWindow({
    width: 260,
    height: 240,
    minWidth: 180,
    minHeight: 120,
    show: false,
    frame: false,
    alwaysOnTop: true,
    fullscreenable: false,
    maximizable: false,
    skipTaskbar: true,
    // The note's own color from the first frame.
    backgroundColor: note.color ?? DEFAULT_STICKY_COLOR,
    title: 'Sticky note',
    icon,
    webPreferences: stickyPreferences
  })
  stickyWindows.set(noteId, win)
  win.on('ready-to-show', () => win.show())
  win.on('closed', () => {
    if (stickyWindows.get(noteId) === win) stickyWindows.delete(noteId)
  })
  loadPage(win, 'sticky.html', { id: noteId })
}

/** The capture window gets the settings and adding a note or a task, nothing else. */
const capturePreferences = {
  ...sharedPreferences,
  preload: join(__dirname, '../preload/capture.js')
}

let captureWindow: BrowserWindow | null = null
let quitting = false
app.on('before-quit', () => {
  quitting = true
})

/**
 * Quick capture (#139): a small box over whatever is on screen, Ekagram minimized or not. Once the
 * thought is saved (or on Escape) the window hides rather than closes, so the next capture opens at
 * once: it's told to start afresh each time it's shown. Opening it while it's open brings it forward.
 */
export function openCaptureWindow(): void {
  if (captureWindow && !captureWindow.isDestroyed()) {
    if (!captureWindow.isVisible()) captureWindow.webContents.send('capture:opened')
    captureWindow.show()
    captureWindow.focus()
    return
  }
  const win = new BrowserWindow({
    width: 520,
    height: 230,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    alwaysOnTop: true,
    fullscreenable: false,
    maximizable: false,
    minimizable: false,
    skipTaskbar: true,
    center: true,
    title: 'Quick capture',
    icon,
    webPreferences: capturePreferences
  })
  captureWindow = win
  win.on('ready-to-show', () => {
    win.show()
    win.focus()
  })
  // Closing (the box is done) hides it for next time, unless the app is quitting.
  win.on('close', (event) => {
    if (quitting || !mainWindow) return
    event.preventDefault()
    win.hide()
  })
  win.on('closed', () => {
    if (captureWindow === win) captureWindow = null
  })
  loadPage(win, 'capture.html')
}

/** Sends an event to every open window (main, focus, mini, sticky notes, capture) that's listening, except
 *  `except` (the window that made the change, which knows already). */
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

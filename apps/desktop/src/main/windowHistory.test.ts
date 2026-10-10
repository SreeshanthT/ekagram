import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { on: vi.fn() }, BrowserWindow: class {}, shell: {} }))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('../../resources/icon.png?asset', () => ({ default: '' }))
vi.mock('./db', () => ({ getNote: vi.fn() }))

const { historyKey, historyStep } = await import('./windowManager')

/** A window whose history is these URLs, at `index`. */
function windowWith(urls: string[], index: number) {
  let at = index
  const history = {
    getActiveIndex: () => at,
    getEntryAtIndex: (i: number) => (urls[i] ? { url: urls[i] } : undefined),
    goBack: vi.fn(() => void at--),
    goForward: vi.fn(() => void at++)
  }
  return { win: { webContents: { navigationHistory: history } } as never, history }
}

describe('Back and Forward in the desktop app (#235)', () => {
  const page = 'file:///app/renderer/index.html'

  it('moves through the app’s places', () => {
    const { win, history } = windowWith([`${page}`, `${page}#/tasks`, `${page}#/notes`], 2)
    expect(historyStep(win, -1)).toBe(true)
    expect(history.goBack).toHaveBeenCalledOnce()
    expect(historyStep(win, 1)).toBe(true)
    expect(history.goForward).toHaveBeenCalledOnce()
  })

  it('takes each system’s own keys: Alt+arrows, or on a Mac Cmd+[ and Cmd+]', () => {
    const key = (k: string, mods: Partial<Record<'alt' | 'control' | 'meta' | 'shift', boolean>>) => ({
      type: 'keyDown',
      key: k,
      alt: false,
      control: false,
      meta: false,
      shift: false,
      ...mods
    })
    expect(historyKey(key('ArrowLeft', { alt: true }), 'win32')).toBe(-1)
    expect(historyKey(key('ArrowRight', { alt: true }), 'linux')).toBe(1)
    // On a Mac, Option+← moves the cursor by a word: left alone.
    expect(historyKey(key('ArrowLeft', { alt: true }), 'darwin')).toBeNull()
    expect(historyKey(key('[', { meta: true }), 'darwin')).toBe(-1)
    expect(historyKey(key(']', { meta: true }), 'darwin')).toBe(1)
    expect(historyKey(key('ArrowLeft', { alt: true, shift: true }), 'win32')).toBeNull()
    expect(historyKey({ ...key('ArrowLeft', { alt: true }), type: 'keyUp' }, 'win32')).toBeNull()
  })

  it('stops at either end, and never leaves the page', () => {
    const start = windowWith([`${page}`, `${page}#/tasks`], 0)
    expect(historyStep(start.win, -1)).toBe(false)
    const end = windowWith([`${page}`, `${page}#/tasks`], 1)
    expect(historyStep(end.win, 1)).toBe(false)
    const other = windowWith(['file:///app/renderer/other.html', `${page}#/tasks`], 1)
    expect(historyStep(other.win, -1)).toBe(false)
    expect(other.history.goBack).not.toHaveBeenCalled()
    expect(historyStep(null, -1)).toBe(false)
  })
})

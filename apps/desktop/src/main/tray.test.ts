import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TimerState } from '@ekagram/contract'

interface MenuItemLike {
  label?: string
  type?: string
  click?: () => void
}

const trayInstance = {
  setToolTip: vi.fn(),
  setTitle: vi.fn(),
  setContextMenu: vi.fn(),
  on: vi.fn()
}
// Arrow functions can't be `new`-ed, so the mock constructor has to be a real `function`.
const TrayMock = vi.fn(function (this: typeof trayInstance) {
  Object.assign(this, trayInstance)
})

const menuBuildFromTemplate = vi.fn((template: MenuItemLike[]) => ({ __template: template }))
const resizedImage = { __resized: true }
const createFromPath = vi.fn(() => ({ resize: vi.fn(() => resizedImage) }))
const appQuit = vi.fn()

vi.mock('electron', () => ({
  Tray: TrayMock,
  Menu: { buildFromTemplate: menuBuildFromTemplate },
  nativeImage: { createFromPath },
  app: { quit: appQuit }
}))

let tickListener: ((state: TimerState) => void) | null = null
const timerEngineMock = {
  getState: vi.fn(),
  onTick: vi.fn((cb: (state: TimerState) => void) => {
    tickListener = cb
    return () => {}
  }),
  start: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  skip: vi.fn()
}
vi.mock('./timerEngine', () => ({ timerEngine: timerEngineMock }))

const showMainWindow = vi.fn()
const openCaptureWindow = vi.fn()
vi.mock('./windowManager', () => ({ showMainWindow, openCaptureWindow }))

function makeState(overrides: Partial<TimerState> = {}): TimerState {
  return {
    status: 'idle',
    phase: 'work',
    mode: 'countdown',
    displaySeconds: 1500,
    durationSeconds: 1500,
    sessionsCompleted: 0,
    linkedTaskId: null,
    ...overrides
  }
}

function lastMenuTemplate(): MenuItemLike[] {
  const call = menuBuildFromTemplate.mock.calls.at(-1)
  return call ? call[0] : []
}

beforeEach(() => {
  vi.clearAllMocks()
  tickListener = null
  vi.resetModules()
})

describe('createTray', () => {
  it('creates a resized 16x16 tray icon', async () => {
    timerEngineMock.getState.mockReturnValue(makeState())
    const { createTray } = await import('./tray')
    createTray()

    expect(createFromPath).toHaveBeenCalled()
    expect(TrayMock).toHaveBeenCalledWith(resizedImage)
  })

  it('is idempotent - a second call does not create a second Tray', async () => {
    timerEngineMock.getState.mockReturnValue(makeState())
    const { createTray } = await import('./tray')
    createTray()
    createTray()

    expect(TrayMock).toHaveBeenCalledTimes(1)
  })

  it('sets an idle tooltip and no title text when idle', async () => {
    timerEngineMock.getState.mockReturnValue(makeState({ status: 'idle' }))
    const { createTray } = await import('./tray')
    createTray()

    expect(trayInstance.setToolTip).toHaveBeenCalledWith('Ekagram — idle')
    expect(trayInstance.setTitle).toHaveBeenCalledWith('')
  })

  it('shows the phase and countdown while running', async () => {
    timerEngineMock.getState.mockReturnValue(makeState({ status: 'running', phase: 'work', displaySeconds: 90 }))
    const { createTray } = await import('./tray')
    createTray()

    expect(trayInstance.setToolTip).toHaveBeenCalledWith('Ekagram — Focus 01:30')
    expect(trayInstance.setTitle).toHaveBeenCalledWith('01:30')
  })

  it('marks the tooltip as paused when paused', async () => {
    timerEngineMock.getState.mockReturnValue(makeState({ status: 'paused', phase: 'shortBreak', displaySeconds: 30 }))
    const { createTray } = await import('./tray')
    createTray()

    expect(trayInstance.setToolTip).toHaveBeenCalledWith('Ekagram — Short break 00:30 (paused)')
  })

  it('offers Start when idle, and no Skip', async () => {
    timerEngineMock.getState.mockReturnValue(makeState({ status: 'idle' }))
    const { createTray } = await import('./tray')
    createTray()

    const labels = lastMenuTemplate().map((i) => i.label)
    expect(labels).toContain('Start')
    expect(labels).not.toContain('Skip')
  })

  it('offers Pause and Skip when running', async () => {
    timerEngineMock.getState.mockReturnValue(makeState({ status: 'running', mode: 'countdown' }))
    const { createTray } = await import('./tray')
    createTray()

    const labels = lastMenuTemplate().map((i) => i.label)
    expect(labels).toContain('Pause')
    expect(labels).toContain('Skip')
  })

  it('offers Resume when paused, and "Finish" instead of "Skip" in countup mode', async () => {
    timerEngineMock.getState.mockReturnValue(makeState({ status: 'paused', mode: 'countup' }))
    const { createTray } = await import('./tray')
    createTray()

    const labels = lastMenuTemplate().map((i) => i.label)
    expect(labels).toContain('Resume')
    expect(labels).toContain('Finish')
  })

  it('only rebuilds the menu when status or mode changes, not on every tick', async () => {
    timerEngineMock.getState.mockReturnValue(makeState({ status: 'running', displaySeconds: 100 }))
    const { createTray } = await import('./tray')
    createTray()
    expect(menuBuildFromTemplate).toHaveBeenCalledTimes(1)

    tickListener!(makeState({ status: 'running', displaySeconds: 99 }))
    expect(menuBuildFromTemplate).toHaveBeenCalledTimes(1)
    expect(trayInstance.setToolTip).toHaveBeenLastCalledWith('Ekagram — Focus 01:39')

    tickListener!(makeState({ status: 'paused', displaySeconds: 99 }))
    expect(menuBuildFromTemplate).toHaveBeenCalledTimes(2)
  })

  it('clicking the tray icon shows the main window', async () => {
    timerEngineMock.getState.mockReturnValue(makeState())
    const { createTray } = await import('./tray')
    createTray()

    const clickHandler = trayInstance.on.mock.calls.find((c) => c[0] === 'click')?.[1] as (() => void) | undefined
    clickHandler?.()

    expect(showMainWindow).toHaveBeenCalled()
  })

  it('menu actions call the corresponding timerEngine methods', async () => {
    timerEngineMock.getState.mockReturnValue(makeState({ status: 'running' }))
    const { createTray } = await import('./tray')
    createTray()

    const template = lastMenuTemplate()
    template.find((i) => i.label === 'Pause')?.click?.()
    expect(timerEngineMock.pause).toHaveBeenCalled()

    template.find((i) => i.label === 'Skip')?.click?.()
    expect(timerEngineMock.skip).toHaveBeenCalled()

    template.find((i) => i.label === 'Quit')?.click?.()
    expect(appQuit).toHaveBeenCalled()
  })
})

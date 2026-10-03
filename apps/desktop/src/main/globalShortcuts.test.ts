import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TimerState } from '@ekagram/contract'

const registered = new Map<string, () => void>()
const register = vi.fn((accelerator: string, callback: () => void) => {
  registered.set(accelerator, callback)
  return true
})
const unregisterAll = vi.fn()

vi.mock('electron', () => ({
  globalShortcut: { register, unregisterAll }
}))

const warn = vi.fn()
vi.mock('./logger', () => ({ log: { warn } }))

const timerEngineMock = {
  getState: vi.fn(),
  start: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  skip: vi.fn()
}
vi.mock('./timerEngine', () => ({ timerEngine: timerEngineMock }))

const openCaptureWindow = vi.fn()
vi.mock('./windowManager', () => ({ openCaptureWindow }))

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

beforeEach(() => {
  vi.clearAllMocks()
  registered.clear()
})

describe('registerGlobalShortcuts', () => {
  it('registers a toggle and a skip accelerator', async () => {
    const { registerGlobalShortcuts } = await import('./globalShortcuts')
    registerGlobalShortcuts()

    expect(registered.has('CommandOrControl+Alt+P')).toBe(true)
    expect(registered.has('CommandOrControl+Alt+S')).toBe(true)
  })

  it('opens quick capture from anywhere with Ctrl/Cmd+Alt+N', async () => {
    const { registerGlobalShortcuts } = await import('./globalShortcuts')
    registerGlobalShortcuts()
    registered.get('CommandOrControl+Alt+N')!()
    expect(openCaptureWindow).toHaveBeenCalledTimes(1)
  })

  it('warns (but does not throw) when a registration fails', async () => {
    register.mockReturnValueOnce(false)
    const { registerGlobalShortcuts } = await import('./globalShortcuts')

    expect(() => registerGlobalShortcuts()).not.toThrow()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('CommandOrControl+Alt+P'))
  })

  it('toggle starts the timer when idle', async () => {
    timerEngineMock.getState.mockReturnValue(makeState({ status: 'idle' }))
    const { registerGlobalShortcuts } = await import('./globalShortcuts')
    registerGlobalShortcuts()

    registered.get('CommandOrControl+Alt+P')!()

    expect(timerEngineMock.start).toHaveBeenCalledWith(null)
  })

  it('toggle pauses the timer when running', async () => {
    timerEngineMock.getState.mockReturnValue(makeState({ status: 'running' }))
    const { registerGlobalShortcuts } = await import('./globalShortcuts')
    registerGlobalShortcuts()

    registered.get('CommandOrControl+Alt+P')!()

    expect(timerEngineMock.pause).toHaveBeenCalled()
  })

  it('toggle resumes the timer when paused', async () => {
    timerEngineMock.getState.mockReturnValue(makeState({ status: 'paused' }))
    const { registerGlobalShortcuts } = await import('./globalShortcuts')
    registerGlobalShortcuts()

    registered.get('CommandOrControl+Alt+P')!()

    expect(timerEngineMock.resume).toHaveBeenCalled()
  })

  it('skip advances the phase when not idle', async () => {
    timerEngineMock.getState.mockReturnValue(makeState({ status: 'running' }))
    const { registerGlobalShortcuts } = await import('./globalShortcuts')
    registerGlobalShortcuts()

    registered.get('CommandOrControl+Alt+S')!()

    expect(timerEngineMock.skip).toHaveBeenCalled()
  })

  it('skip does nothing when idle', async () => {
    timerEngineMock.getState.mockReturnValue(makeState({ status: 'idle' }))
    const { registerGlobalShortcuts } = await import('./globalShortcuts')
    registerGlobalShortcuts()

    registered.get('CommandOrControl+Alt+S')!()

    expect(timerEngineMock.skip).not.toHaveBeenCalled()
  })
})

describe('unregisterGlobalShortcuts', () => {
  it('unregisters every global shortcut', async () => {
    const { unregisterGlobalShortcuts } = await import('./globalShortcuts')
    unregisterGlobalShortcuts()

    expect(unregisterAll).toHaveBeenCalled()
  })
})

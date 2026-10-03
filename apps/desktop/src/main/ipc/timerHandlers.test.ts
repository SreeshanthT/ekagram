import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionCompleteEvent, TimerState } from '@ekagram/contract'

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, IpcHandler>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => handlers.set(channel, fn)
  }
}))

let tickListener: ((state: TimerState) => void) | null = null
let completeListener: ((event: SessionCompleteEvent) => void) | null = null
const timerEngineMock = {
  getState: vi.fn(),
  start: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  skip: vi.fn(),
  reset: vi.fn(),
  onTick: vi.fn((cb: (state: TimerState) => void) => {
    tickListener = cb
    return () => {}
  }),
  onSessionComplete: vi.fn((cb: (event: SessionCompleteEvent) => void) => {
    completeListener = cb
    return () => {}
  })
}
vi.mock('../timerEngine', () => ({ timerEngine: timerEngineMock }))

const broadcast = vi.fn()
const openFocusWindow = vi.fn()
vi.mock('../windowManager', () => ({ broadcast, openFocusWindow }))

const notifyPhaseComplete = vi.fn()
vi.mock('../notifications', () => ({ notifyPhaseComplete }))

const getSettings = vi.fn()
vi.mock('../db', () => ({ getSettings }))

beforeEach(async () => {
  vi.clearAllMocks()
  handlers.clear()
  tickListener = null
  completeListener = null
  const { registerTimerHandlers } = await import('./timerHandlers')
  registerTimerHandlers()
})

describe('timer:start', () => {
  it('starts the timer without opening the focus window when the setting is off', async () => {
    getSettings.mockReturnValue({ autoOpenFocusWindow: false })

    await handlers.get('timer:start')!(null, 'task-1')

    expect(timerEngineMock.start).toHaveBeenCalledWith('task-1', null)
    expect(openFocusWindow).not.toHaveBeenCalled()
  })

  it('auto-opens the focus window when the setting is on', async () => {
    getSettings.mockReturnValue({ autoOpenFocusWindow: true })

    await handlers.get('timer:start')!(null, null)

    expect(timerEngineMock.start).toHaveBeenCalledWith(null, null)
    expect(openFocusWindow).toHaveBeenCalled()
  })

  it('links the focus to a calendar event, and refuses a malformed one', async () => {
    getSettings.mockReturnValue({ autoOpenFocusWindow: false })

    await handlers.get('timer:start')!(null, null, 'event-1')
    expect(timerEngineMock.start).toHaveBeenCalledWith(null, 'event-1')

    expect(() => handlers.get('timer:start')!(null, null, { id: 'x' })).toThrow()
  })
})

describe('other timer handlers', () => {
  it('delegate directly to the timer engine', async () => {
    await handlers.get('timer:pause')!(null)
    await handlers.get('timer:resume')!(null)
    await handlers.get('timer:skip')!(null)
    await handlers.get('timer:reset')!(null)

    expect(timerEngineMock.pause).toHaveBeenCalled()
    expect(timerEngineMock.resume).toHaveBeenCalled()
    expect(timerEngineMock.skip).toHaveBeenCalled()
    expect(timerEngineMock.reset).toHaveBeenCalled()
  })
})

describe('tick/session-complete wiring', () => {
  it('broadcasts every tick', () => {
    const state = { status: 'running' } as TimerState
    tickListener!(state)
    expect(broadcast).toHaveBeenCalledWith('timer:tick', state)
  })

  it('broadcasts and notifies on session complete', () => {
    const event: SessionCompleteEvent = { completedPhase: 'work', nextPhase: 'shortBreak', linkedTaskId: null }
    completeListener!(event)
    expect(broadcast).toHaveBeenCalledWith('timer:sessionComplete', event)
    expect(notifyPhaseComplete).toHaveBeenCalledWith(event)
  })
})

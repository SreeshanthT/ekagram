import { afterEach, describe, expect, it, vi } from 'vitest'
import { TimerHost } from './timer-host'
import type { TimerSettings } from './timer'

const settings: TimerSettings = {
  workDurationMin: 1,
  shortBreakDurationMin: 1,
  longBreakDurationMin: 2,
  sessionsBeforeLongBreak: 4,
  countMode: 'countdown'
}

function host(overrides: Partial<ConstructorParameters<typeof TimerHost>[0]> = {}) {
  const deps = {
    getSettings: () => settings,
    incrementCompletedPomodoro: vi.fn(async () => {}),
    addFocusSession: vi.fn(async () => {}),
    onError: vi.fn(),
    ...overrides
  }
  return { timer: new TimerHost(deps), deps }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('TimerHost', () => {
  it('counts down, saves the finished focus session, and starts the break', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-10-02T09:00:00.000Z') })
    const { timer, deps } = host()
    const completed = vi.fn()
    timer.onSessionComplete(completed)

    timer.start('task-1')
    expect(timer.getState()).toMatchObject({ status: 'running', phase: 'work', displaySeconds: 60 })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(timer.getState().displaySeconds).toBe(30)

    await vi.advanceTimersByTimeAsync(31_000)
    expect(deps.incrementCompletedPomodoro).toHaveBeenCalledWith('task-1')
    expect(deps.addFocusSession).toHaveBeenCalledWith({
      taskId: 'task-1',
      startedAt: '2026-10-02T09:00:00.000Z',
      durationSeconds: 60
    })
    expect(completed).toHaveBeenCalledOnce()
    expect(timer.getState().phase).toBe('shortBreak')
    timer.dispose()
  })

  it('completes a phase once when a skip lands on a due tick', async () => {
    vi.useFakeTimers({ now: 0 })
    const { timer, deps } = host()
    timer.start(null)
    vi.setSystemTime(60_000) // due, but the interval hasn't fired yet
    const skipped = timer.skip()
    await vi.advanceTimersByTimeAsync(1000) // the tick fires while the skip's saves are in flight
    await skipped
    expect(deps.addFocusSession).toHaveBeenCalledOnce()
    expect(timer.getState().phase).toBe('shortBreak')
    timer.dispose()
  })

  it('saves the session even when counting the pomodoro fails', async () => {
    vi.useFakeTimers({ now: 0 })
    const { timer, deps } = host({
      incrementCompletedPomodoro: vi.fn(async () => {
        throw new Error('task deleted')
      })
    })
    timer.start('gone')
    await timer.skip()
    expect(deps.onError).toHaveBeenCalledWith('Failed to increment completed pomodoro count', expect.any(Error))
    expect(deps.addFocusSession).toHaveBeenCalledOnce()
    expect(timer.getState().phase).toBe('shortBreak')
    timer.dispose()
  })

  it('pauses without losing time, and resets', async () => {
    vi.useFakeTimers({ now: 0 })
    const { timer } = host()
    const ticks: number[] = []
    timer.onTick((s) => ticks.push(s.displaySeconds))
    timer.start(null)
    await vi.advanceTimersByTimeAsync(10_000)
    timer.pause()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(timer.getState()).toMatchObject({ status: 'paused', displaySeconds: 50 })
    timer.reset()
    expect(timer.getState().status).toBe('idle')
    expect(ticks.length).toBeGreaterThan(5)
    timer.dispose()
  })
})

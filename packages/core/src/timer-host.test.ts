import { afterEach, describe, expect, it, vi } from 'vitest'
import { TimerHost, type Ticker } from './timer-host'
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
      eventId: null,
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

  it('restores a saved running timer, counting the time it was away', async () => {
    vi.useFakeTimers({ now: 0 })
    const { timer } = host()
    timer.start('task-1')
    const saved = timer.snapshot()
    timer.dispose()

    vi.setSystemTime(20_000) // a reload, 20 s later
    const { timer: reloaded } = host()
    reloaded.init(saved)
    expect(reloaded.getState()).toMatchObject({ status: 'running', displaySeconds: 40, linkedTaskId: 'task-1' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(reloaded.getState().displaySeconds).toBe(39)
    reloaded.dispose()
  })

  it('reports every change, and leaves a due phase to the host that completes them', async () => {
    vi.useFakeTimers({ now: 0 })
    const changes: string[] = []
    const follower = host({ canComplete: () => false, onChange: (s) => changes.push(s.status) })
    const leader = host()
    follower.timer.start(null)
    leader.timer.adopt(follower.timer.snapshot())
    expect(changes).toEqual(['running'])

    await vi.advanceTimersByTimeAsync(61_000)
    // The leader completed it and saved the session once; the follower waits for its state.
    expect(leader.deps.addFocusSession).toHaveBeenCalledOnce()
    expect(follower.deps.addFocusSession).not.toHaveBeenCalled()
    expect(follower.timer.getState().phase).toBe('work')
    follower.timer.adopt(leader.timer.snapshot())
    expect(follower.timer.getState().phase).toBe('shortBreak')

    const heard = vi.fn()
    follower.timer.onSessionComplete(heard)
    follower.timer.announce({ completedPhase: 'work', nextPhase: 'shortBreak', linkedTaskId: null })
    expect(heard).toHaveBeenCalledOnce()
    follower.timer.dispose()
    leader.timer.dispose()
  })

  it('ticks from the ticker it is given', () => {
    const stop = vi.fn()
    const ticker = vi.fn<Ticker>(() => stop)
    const { timer } = host({ ticker })
    timer.start(null)
    expect(ticker).toHaveBeenCalledWith(expect.any(Function), 1000)
    timer.pause()
    expect(stop).toHaveBeenCalledOnce()
  })

  it('ignores a state from a phase that is already over', async () => {
    vi.useFakeTimers({ now: 0 })
    const leader = host()
    const follower = host({ canComplete: () => false })
    leader.timer.start(null)
    follower.timer.adopt(leader.timer.snapshot())
    await vi.advanceTimersByTimeAsync(61_000) // the leader completes the work phase
    // The follower hasn't heard yet and pauses the finished work phase.
    follower.timer.pause()
    expect(leader.timer.adopt(follower.timer.snapshot())).toBe(false)
    expect(leader.timer.getState()).toMatchObject({ phase: 'shortBreak', status: 'running' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(leader.deps.addFocusSession).toHaveBeenCalledOnce()
    leader.timer.dispose()
    follower.timer.dispose()
  })
})

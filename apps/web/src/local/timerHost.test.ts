import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@ekagram/contract/constants'
import { createTimerHost } from './timerHost'

afterEach(() => {
  vi.useRealTimers()
})

describe('page timer host', () => {
  it('counts down, records the finished focus session, and starts the break', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-10-02T09:00:00.000Z') })
    const recordFocus = vi.fn(async () => {})
    const host = createTimerHost({
      getSettings: async () => ({ ...DEFAULT_SETTINGS, workDurationMin: 1, countMode: 'countdown' as const }),
      recordFocus
    })
    const completed = vi.fn()
    host.onSessionComplete(completed)

    await host.start('task-1')
    expect(await host.getState()).toMatchObject({ status: 'running', phase: 'work', displaySeconds: 60 })
    await vi.advanceTimersByTimeAsync(30_000)
    expect((await host.getState()).displaySeconds).toBe(30)

    await vi.advanceTimersByTimeAsync(31_000)
    expect(recordFocus).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 'task-1', startedAt: '2026-10-02T09:00:00.000Z', durationSeconds: 60 })
    )
    expect(completed).toHaveBeenCalledOnce()
    expect((await host.getState()).phase).toBe('shortBreak')
    host.dispose()
  })

  it('pauses without losing time, and resets', async () => {
    vi.useFakeTimers({ now: 0 })
    const host = createTimerHost({ getSettings: async () => DEFAULT_SETTINGS, recordFocus: async () => {} })
    const ticks: number[] = []
    host.onTick((s) => ticks.push(s.displaySeconds))
    await host.start(null)
    await vi.advanceTimersByTimeAsync(10_000)
    await host.pause()
    await vi.advanceTimersByTimeAsync(60_000)
    const paused = await host.getState()
    expect(paused.status).toBe('paused')
    expect(paused.displaySeconds).toBe(DEFAULT_SETTINGS.workDurationMin * 60 - 10)
    await host.reset()
    expect((await host.getState()).status).toBe('idle')
    expect(ticks.length).toBeGreaterThan(5)
    host.dispose()
  })

  it('moves on even if saving the session fails', async () => {
    vi.useFakeTimers({ now: 0 })
    const onError = vi.fn()
    const host = createTimerHost({
      getSettings: async () => DEFAULT_SETTINGS,
      recordFocus: async () => {
        throw new Error('quota exceeded')
      },
      onError
    })
    await host.start(null)
    await host.skip()
    expect(onError).toHaveBeenCalled()
    expect((await host.getState()).phase).toBe('shortBreak')
    host.dispose()
  })
})

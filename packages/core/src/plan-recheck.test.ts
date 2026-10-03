import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REFUSAL_RECHECK_MS, createRefusalRecheck } from './plan-recheck'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

function setup(lastRead = Date.now()) {
  let inFlight: Promise<unknown> | null = null
  const read = vi.fn()
  const recheck = createRefusalRecheck({ lastReadAt: () => lastRead, inFlight: () => inFlight, read })
  return {
    read,
    recheck,
    setInFlight: (p: Promise<unknown> | null) => (inFlight = p),
    setLastRead: (at: number) => (lastRead = at)
  }
}

describe('reading the plan again after a refusal', () => {
  it('waits until a few seconds after the last read, and reads once for refusals that come together', async () => {
    const { read, recheck } = setup()
    recheck.schedule()
    recheck.schedule()
    await vi.advanceTimersByTimeAsync(REFUSAL_RECHECK_MS - 1)
    expect(read).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('reads at once when the last read is older than that', async () => {
    const { read, recheck } = setup(Date.now() - 60_000)
    recheck.schedule()
    await vi.advanceTimersByTimeAsync(0)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('waits for a read under way (it may predate the refusal), then reads again', async () => {
    const t = setup(Date.now() - 60_000)
    let finish!: () => void
    t.setInFlight(new Promise<void>((resolve) => (finish = resolve)))
    t.recheck.schedule()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.read).not.toHaveBeenCalled()
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.read).toHaveBeenCalledTimes(1)
  })

  it('reads nothing once cancelled, even if the timer had already fired', async () => {
    const t = setup(Date.now() - 60_000)
    t.recheck.schedule()
    t.recheck.cancel()
    await vi.advanceTimersByTimeAsync(REFUSAL_RECHECK_MS)
    expect(t.read).not.toHaveBeenCalled()

    let finish!: () => void
    t.setInFlight(new Promise<void>((resolve) => (finish = resolve)))
    t.recheck.schedule()
    await vi.advanceTimersByTimeAsync(0) // fired, waiting for the read under way
    t.recheck.cancel()
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.read).not.toHaveBeenCalled()
  })
})

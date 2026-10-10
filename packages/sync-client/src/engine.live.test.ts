import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SyncEngine, type SyncEngineOptions } from './engine'
import { MemoryStorage } from './memory-storage'
import { FakeNetwork, FakeServer } from './testing/fake-server'
import type { LiveEvent, SyncTransport, TransportResult } from './transport'

// Real-time sync (#245): the engine listens to the server's live stream and syncs on its notices.

/** One open live stream the test feeds events into. */
class FakeStream {
  private queue: LiveEvent[] = []
  private wake: (() => void) | null = null
  private ended = false
  constructor(readonly signal: AbortSignal) {
    signal.addEventListener('abort', () => this.end())
  }
  send(event: LiveEvent) {
    this.queue.push(event)
    this.wake?.()
  }
  end() {
    this.ended = true
    this.wake?.()
  }
  get open() {
    return !this.ended
  }
  async *events(): AsyncGenerator<LiveEvent> {
    for (;;) {
      while (this.queue.length > 0) yield this.queue.shift()!
      if (this.ended) return
      await new Promise<void>((resolve) => (this.wake = resolve))
      this.wake = null
    }
  }
}

/** The fake sync network, plus a live stream. */
class LiveNetwork implements SyncTransport {
  streams: FakeStream[] = []
  pulls = 0
  listens = 0
  /** The answer to the next listen calls, instead of a stream (a refusal, say). */
  refuse: TransportResult<never> | null = null
  constructor(readonly network: FakeNetwork) {}
  push: SyncTransport['push'] = (mutations) => this.network.push(mutations)
  pull: SyncTransport['pull'] = (since, limit) => {
    this.pulls++
    return this.network.pull(since, limit)
  }
  listen = async (signal: AbortSignal) => {
    this.listens++
    if (this.refuse) return this.refuse
    const stream = new FakeStream(signal)
    this.streams.push(stream)
    return { ok: true as const, data: stream.events() }
  }
  get current() {
    return this.streams.at(-1)!
  }
}

function setup(options: Partial<SyncEngineOptions> = {}) {
  const server = new FakeServer()
  const live = new LiveNetwork(new FakeNetwork(server))
  const engine = new SyncEngine({ storage: new MemoryStorage(), transport: live, random: () => 1, ...options })
  return { server, live, engine }
}

/** Lets pending promises and the given time run. */
const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the live stream', () => {
  it('opens after the first sync, catches up when ready, and syncs on a notice', async () => {
    const { live, engine } = setup()
    engine.start()
    await advance()
    expect(live.streams).toHaveLength(1)
    const before = live.pulls

    live.current.send({ type: 'ready' })
    await advance(300)
    expect(engine.isLive()).toBe(true)
    expect(live.pulls).toBe(before + 1) // catch-up for what changed while it wasn't connected

    live.current.send({ type: 'changed' })
    await advance(300)
    expect(live.pulls).toBe(before + 2)
    engine.stop()
  })

  it('takes a burst of notices as one sync', async () => {
    const { live, engine } = setup()
    engine.start()
    await advance()
    live.current.send({ type: 'ready' })
    await advance(300)
    const before = live.pulls
    for (let i = 0; i < 10; i++) live.current.send({ type: 'changed' })
    await advance(300)
    expect(live.pulls).toBe(before + 1)
    engine.stop()
  })

  it('polls only every 5 minutes while live, and every minute again once the stream closes', async () => {
    const { live, engine } = setup({ live: { staleMs: 60 * 60_000 } }) // no pings in this test
    engine.start()
    await advance()
    live.current.send({ type: 'ready' })
    await advance(300)
    const before = live.pulls
    await advance(4 * 60_000)
    expect(live.pulls).toBe(before) // the stream says when to sync
    await advance(60_000)
    expect(live.pulls).toBe(before + 1)

    live.current.end()
    await advance()
    expect(engine.isLive()).toBe(false)
    const closedAt = live.pulls
    await advance(60_000)
    expect(live.pulls).toBe(closedAt + 1)
    engine.stop()
  })

  it('reconnects with growing, jittered delays, and when the server asks, after its delay', async () => {
    const { live, engine } = setup({ random: () => 0 }) // the shortest jitter: half the delay
    engine.start()
    await advance()
    live.current.end() // dropped before it was ready
    await advance(499)
    expect(live.streams).toHaveLength(1)
    await advance(1)
    expect(live.streams).toHaveLength(2) // 1 s × 0.5
    live.current.end()
    await advance(999)
    expect(live.streams).toHaveLength(2)
    await advance(1)
    expect(live.streams).toHaveLength(3) // 2 s × 0.5

    // Ready resets the backoff; a server closing asks back after its own spread-out delay.
    live.current.send({ type: 'ready' })
    live.current.send({ type: 'reconnect', inMs: 7000 })
    await advance(6999)
    expect(live.streams).toHaveLength(3)
    await advance(1)
    expect(live.streams).toHaveLength(4)
    engine.stop()
  })

  it('takes a silent stream for dead and reconnects', async () => {
    const { live, engine } = setup({ live: { staleMs: 60_000 } })
    engine.start()
    await advance()
    live.current.send({ type: 'ready' })
    await advance(50_000)
    live.current.send({ type: 'ping' }) // still there
    await advance(50_000)
    expect(live.current.open).toBe(true)
    await advance(10_001)
    expect(live.streams[0]!.open).toBe(false)
    await advance(2000)
    expect(live.streams).toHaveLength(2)
    engine.stop()
  })

  it('stops listening when signed out or over the device limit, and after stop()', async () => {
    const { live, engine } = setup()
    engine.start()
    await advance()
    live.current.send({ type: 'ready' })
    await advance()
    // A refused stream (turned off on the server, say) is tried again only after 15 minutes.
    live.refuse = { ok: false, kind: 'http', status: 404 }
    live.current.end()
    await advance(1000)
    const refusedAt = live.listens
    await advance(14 * 60_000)
    expect(live.listens).toBe(refusedAt)
    await advance(60_000)
    expect(live.listens).toBe(refusedAt + 1)

    engine.stop()
    live.refuse = null
    await advance(60 * 60_000)
    expect(live.listens).toBe(refusedAt + 1)
    expect(engine.isLive()).toBe(false)
  })

  it('keeps to its backoff after a failure, however many notices arrive', async () => {
    const { live, engine } = setup({ live: { staleMs: 60 * 60_000 } })
    engine.start()
    await advance()
    live.current.send({ type: 'ready' })
    await advance(300)
    live.network.failNext(...Array.from({ length: 5 }, () => ({ kind: 'status' as const, status: 503 })))
    live.current.send({ type: 'changed' })
    await advance(300) // the sync fails: backing off for 1 s
    expect(engine.getStatus().state).toBe('error')
    const failedAt = live.pulls
    for (let i = 0; i < 5; i++) {
      live.current.send({ type: 'changed' })
      await advance(100)
    }
    expect(live.pulls).toBe(failedAt)
    engine.stop()
  })

  it('keeps polling as before with a transport that has no live stream', async () => {
    const server = new FakeServer()
    const network = new FakeNetwork(server)
    const pull = vi.spyOn(network, 'pull')
    const engine = new SyncEngine({ storage: new MemoryStorage(), transport: network, random: () => 1 })
    engine.start()
    await advance()
    const before = pull.mock.calls.length
    await advance(60_000)
    expect(pull.mock.calls.length).toBe(before + 1)
    expect(engine.isLive()).toBe(false)
    engine.stop()
  })
})

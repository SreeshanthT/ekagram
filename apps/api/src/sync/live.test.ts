import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSyncHub, openLiveStream } from './live'

// The hub and a stream's writing, without a database or a network (#245); live.db.test.ts covers them
// over real HTTP and Postgres.

/** A response body that records what's written. */
function sink() {
  const out = {
    chunks: [] as string[],
    writableEnded: false,
    write(chunk: string) {
      out.chunks.push(chunk)
    },
    end() {
      out.writableEnded = true
    },
    events: () => out.chunks.map((c) => /^event: (\w+)/.exec(c)?.[1] ?? (c.startsWith(':') ? 'ping' : '?'))
  }
  return out
}

const inAnHour = () => new Date(Date.now() + 60 * 60_000)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('a live stream', () => {
  it('sends ready, then at most one changed per cooldown, owing one for notices that arrived in it', () => {
    const out = sink()
    const stream = openLiveStream(out, {
      userId: 'u',
      sessionId: 's',
      sessionExpiresAt: inAnHour(),
      options: { coalesceMs: 300 }
    })
    expect(out.events()).toEqual(['ready'])
    stream.changed()
    stream.changed()
    stream.changed()
    expect(out.events()).toEqual(['ready', 'changed'])
    vi.advanceTimersByTime(300)
    expect(out.events()).toEqual(['ready', 'changed', 'changed']) // the one owed
    vi.advanceTimersByTime(300)
    expect(out.events()).toEqual(['ready', 'changed', 'changed']) // nothing more was owed
    stream.end()
  })

  it('says nothing once ended, ends once, and tells its owner once', () => {
    const out = sink()
    const onDispose = vi.fn()
    const stream = openLiveStream(out, { userId: 'u', sessionId: 's', sessionExpiresAt: inAnHour(), onDispose })
    stream.end(1000)
    stream.end(2000)
    stream.dispose()
    stream.changed()
    vi.advanceTimersByTime(60_000)
    expect(out.events()).toEqual(['ready', 'reconnect'])
    expect(out.chunks[1]).toContain('{"inMs":1000}')
    expect(onDispose).toHaveBeenCalledOnce()
  })

  it('closes when its session expires, if that comes before its lifetime', () => {
    const out = sink()
    openLiveStream(out, {
      userId: 'u',
      sessionId: 's',
      sessionExpiresAt: new Date(Date.now() + 1000),
      options: { maxLifetimeMs: 60_000, lifetimeJitterMs: 0, reconnectSpreadMs: 0, heartbeatMs: 10_000 }
    })
    vi.advanceTimersByTime(999)
    expect(out.writableEnded).toBe(false)
    vi.advanceTimersByTime(1)
    expect(out.events()).toEqual(['ready', 'reconnect'])
    expect(out.writableEnded).toBe(true)
  })

  it('writes nothing more to a response that has already ended', () => {
    const out = sink()
    const stream = openLiveStream(out, { userId: 'u', sessionId: 's', sessionExpiresAt: inAnHour() })
    out.writableEnded = true
    stream.changed()
    vi.advanceTimersByTime(30_000) // a heartbeat
    expect(out.events()).toEqual(['ready'])
    stream.dispose()
  })
})

describe('the hub', () => {
  function streamFor(userId: string, sessionId: string) {
    return { userId, sessionId, changed: vi.fn(), end: vi.fn() }
  }

  it("tells an account's streams, skipping the session that made the change", () => {
    const hub = createSyncHub()
    const laptop = streamFor('u', 'laptop')
    const phone = streamFor('u', 'phone')
    const someoneElse = streamFor('v', 'tablet')
    for (const s of [laptop, phone, someoneElse]) hub.add(s)
    hub.changed('u', 'laptop')
    expect(laptop.changed).not.toHaveBeenCalled()
    expect(phone.changed).toHaveBeenCalledOnce()
    expect(someoneElse.changed).not.toHaveBeenCalled()
    hub.changed('nobody')
    expect(hub.size()).toBe(3)
  })

  it('spreads a catch-up for everyone over the given time', () => {
    const hub = createSyncHub({ random: () => 0.5 })
    const a = streamFor('u', 'a')
    const b = streamFor('v', 'b')
    hub.add(a)
    hub.add(b)
    hub.changedEverywhere(10_000)
    vi.advanceTimersByTime(4999)
    expect(a.changed).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(a.changed).toHaveBeenCalledOnce()
    expect(b.changed).toHaveBeenCalledOnce()
  })

  it('ends a session’s stream, closes everyone with a delay each, and removes each once', () => {
    const hub = createSyncHub()
    const a = streamFor('u', 'a')
    const b = streamFor('u', 'b')
    const removeA = hub.add(a)
    hub.add(b)
    hub.endSession('a')
    hub.endSession('unknown')
    expect(a.end).toHaveBeenCalledWith()
    removeA()
    removeA()
    expect(hub.size()).toBe(1)
    let n = 0
    hub.closeAll(() => ++n * 100)
    expect(b.end).toHaveBeenCalledWith(100)
  })
})

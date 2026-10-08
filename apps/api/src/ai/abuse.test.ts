import { describe, expect, it } from 'vitest'
import { createBurstLimiter } from './abuse'

describe('the AI burst limiter', () => {
  it('allows so many requests per window and account, then says how long to wait', () => {
    let now = 0
    const allow = createBurstLimiter({ max: 2, windowMs: 1000 }, () => now)
    expect(allow('a')).toEqual({ ok: true })
    now = 100
    expect(allow('a')).toEqual({ ok: true })
    expect(allow('a')).toEqual({ ok: false, retryAfterMs: 900 })
    expect(allow('b')).toEqual({ ok: true })
    now = 1001
    expect(allow('a')).toEqual({ ok: true })
  })
})

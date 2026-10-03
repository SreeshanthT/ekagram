import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { decryptToken, encryptToken } from './crypto'

const key = randomBytes(32)

describe('calendar token encryption', () => {
  it('round-trips, with a fresh ciphertext each time', () => {
    const a = encryptToken(key, 'u1', 'refresh-secret')
    const b = encryptToken(key, 'u1', 'refresh-secret')
    expect(a).not.toBe(b)
    expect(a).not.toContain('refresh-secret')
    expect(decryptToken(key, 'u1', a)).toBe('refresh-secret')
  })

  it('reads nothing with another key, for another account, or once tampered with', () => {
    const stored = encryptToken(key, 'u1', 'refresh-secret')
    expect(decryptToken(randomBytes(32), 'u1', stored)).toBeNull()
    expect(decryptToken(key, 'u2', stored)).toBeNull()
    const [v, iv, tag, ct] = stored.split('.')
    const flipped = Buffer.from(ct, 'base64url')
    flipped[0] ^= 1
    expect(decryptToken(key, 'u1', [v, iv, tag, flipped.toString('base64url')].join('.'))).toBeNull()
    expect(decryptToken(key, 'u1', 'plain-token')).toBeNull()
  })
})

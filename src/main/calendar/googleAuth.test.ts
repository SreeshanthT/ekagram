import { beforeEach, describe, expect, it, vi } from 'vitest'

const safeStorageMocks = {
  isEncryptionAvailable: vi.fn(),
  encryptString: vi.fn(),
  decryptString: vi.fn()
}
vi.mock('electron', () => ({
  safeStorage: safeStorageMocks,
  shell: { openExternal: vi.fn() }
}))

beforeEach(() => {
  vi.clearAllMocks()
})

describe('isTokenEncryptionAvailable', () => {
  it('reflects safeStorage.isEncryptionAvailable()', async () => {
    const { isTokenEncryptionAvailable } = await import('./googleAuth')
    safeStorageMocks.isEncryptionAvailable.mockReturnValue(true)
    expect(isTokenEncryptionAvailable()).toBe(true)
    safeStorageMocks.isEncryptionAvailable.mockReturnValue(false)
    expect(isTokenEncryptionAvailable()).toBe(false)
  })
})

describe('encryptTokenSet / decryptTokenSet', () => {
  it('round-trips a token set through safeStorage', async () => {
    const { encryptTokenSet, decryptTokenSet } = await import('./googleAuth')
    const tokens = { accessToken: 'access-123', refreshToken: 'refresh-456', expiresAt: 1234567890 }

    safeStorageMocks.isEncryptionAvailable.mockReturnValue(true)
    safeStorageMocks.encryptString.mockImplementation((s: string) => Buffer.from(`encrypted:${s}`))
    safeStorageMocks.decryptString.mockImplementation((buf: Buffer) => buf.toString('utf-8').replace(/^encrypted:/, ''))

    const encrypted = encryptTokenSet(tokens)
    expect(typeof encrypted).toBe('string')
    expect(safeStorageMocks.encryptString).toHaveBeenCalledWith(JSON.stringify(tokens))

    const decrypted = decryptTokenSet(encrypted)
    expect(decrypted).toEqual(tokens)
  })

  it('throws instead of storing a token in plaintext when encryption is unavailable', async () => {
    const { encryptTokenSet } = await import('./googleAuth')
    safeStorageMocks.isEncryptionAvailable.mockReturnValue(false)

    expect(() => encryptTokenSet({ accessToken: 'a', refreshToken: 'r', expiresAt: 0 })).toThrow()
    expect(safeStorageMocks.encryptString).not.toHaveBeenCalled()
  })
})

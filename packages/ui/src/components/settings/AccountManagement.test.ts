import { describe, expect, it } from 'vitest'
import { describeDevice } from './AccountManagement'

const t = (key: string, options?: Record<string, unknown>) =>
  key === 'account.manage.browserOn' ? `${options?.browser} on ${options?.os}` : key

describe('describeDevice', () => {
  it('names devices from their user agent', () => {
    expect(describeDevice('node', t)).toBe('account.manage.desktopApp')
    expect(
      describeDevice(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
        t
      )
    ).toBe('Chrome on Windows')
    expect(
      describeDevice(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15',
        t
      )
    ).toBe('Safari on macOS')
    expect(describeDevice('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', t)).toBe(
      'Firefox on Linux'
    )
    expect(describeDevice(null, t)).toBe('account.manage.unknownDevice')
  })
})

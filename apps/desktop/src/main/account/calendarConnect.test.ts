import { describe, expect, it, vi } from 'vitest'
import { connectGoogleCalendar, isConsentUrl } from './calendarConnect'

const started = (url: string) => async () => ({ ok: true as const, value: { url } })

describe('connecting Google Calendar from the desktop', () => {
  it('opens only web pages from the server', () => {
    expect(isConsentUrl('https://accounts.google.com/o/oauth2/v2/auth?x=1')).toBe(true)
    expect(isConsentUrl('http://127.0.0.1:5199/o/oauth2/v2/auth')).toBe(true)
    expect(isConsentUrl('http://accounts.google.com/')).toBe(false)
    expect(isConsentUrl('file:///C:/Windows/System32/calc.exe')).toBe(false)
    expect(isConsentUrl('ms-settings:privacy')).toBe(false)
    expect(isConsentUrl('not a url')).toBe(false)
  })

  it('refuses a consent URL that isn’t a web page, without opening it', async () => {
    const openExternal = vi.fn(async () => {})
    const result = await connectGoogleCalendar({
      start: started('file:///etc/passwd'),
      finish: vi.fn(),
      openExternal
    })
    expect(result).toEqual({ ok: false, reason: 'unavailable' })
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('finishes only with an answer for its own attempt', async () => {
    let back = ''
    const finish = vi.fn(async () => ({
      ok: true as const,
      value: { outcome: 'connected' as const, connection: {} as never }
    }))
    const result = await connectGoogleCalendar({
      start: async (returnTo) => {
        back = returnTo
        return { ok: true, value: { url: 'https://accounts.google.test/consent?state=mine' } }
      },
      finish,
      openExternal: async () => {
        // Something else knocking first, with another attempt's state: turned away.
        const forged = await fetch(`${back}?calendar_state=theirs&calendar_code=x`)
        expect(forged.status).toBe(400)
        void fetch(`${back}?calendar_state=mine&calendar_code=real`)
      }
    })
    expect(result).toEqual({ ok: true, outcome: 'connected' })
    expect(finish).toHaveBeenCalledExactlyOnceWith('mine', 'real')
  })

  it('reports an outcome from Google’s page, and gives up after a while', async () => {
    let back = ''
    const cancelled = await connectGoogleCalendar({
      start: async (returnTo) => {
        back = returnTo
        return { ok: true, value: { url: 'https://accounts.google.test/consent?state=s' } }
      },
      finish: vi.fn(),
      openExternal: async () => void fetch(`${back}?calendar=missing_permission`)
    })
    expect(cancelled).toEqual({ ok: true, outcome: 'missing_permission' })

    const timedOut = await connectGoogleCalendar({
      start: started('https://accounts.google.test/consent?state=s'),
      finish: vi.fn(),
      openExternal: async () => {},
      timeoutMs: 50
    })
    expect(timedOut).toEqual({ ok: true, outcome: 'cancelled' })
  })
})

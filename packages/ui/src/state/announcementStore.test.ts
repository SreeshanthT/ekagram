import type { ShownAnnouncement } from '@ekagram/contract/constants'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configurePlatform, type PlatformApi } from '../platform'
import { ANNOUNCEMENT_POLL_MS, useAnnouncements } from './announcementStore'

let answer: ShownAnnouncement[] | null
const announcements = vi.fn(async () => answer)
const notice = (id: string, kind: 'banner' | 'modal' = 'banner'): ShownAnnouncement => ({
  id,
  title: `Title ${id}`,
  body: 'Body',
  kind
})

// No DOM here: a small stand-in for the browser's storage.
const store = new Map<string, string>()
const storage = {
  getItem: vi.fn((key: string) => store.get(key) ?? null),
  setItem: vi.fn((key: string, value: string) => void store.set(key, value))
}
vi.stubGlobal('localStorage', storage)

beforeEach(() => {
  vi.useFakeTimers()
  store.clear()
  answer = [notice('a'), notice('b', 'modal')]
  announcements.mockClear()
  configurePlatform({ app: { announcements } } as unknown as PlatformApi)
  useAnnouncements.setState({ shown: [], dismissed: [] })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('announcements in the apps (#160)', () => {
  it('reads them at once and every 10 minutes', async () => {
    const stop = useAnnouncements.getState().start()
    await vi.advanceTimersByTimeAsync(0)
    expect(useAnnouncements.getState().shown.map((a) => a.id)).toEqual(['a', 'b'])
    answer = [notice('c')]
    await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_POLL_MS)
    expect(useAnnouncements.getState().shown.map((a) => a.id)).toEqual(['c'])
    stop()
    await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_POLL_MS)
    expect(announcements).toHaveBeenCalledTimes(2)
  })

  it('remembers a dismissal on this device, across restarts', async () => {
    await useAnnouncements.getState().refresh()
    useAnnouncements.getState().dismiss('a')
    expect(useAnnouncements.getState().shown.map((a) => a.id)).toEqual(['b'])
    expect(JSON.parse(localStorage.getItem('ekagram.announcements.dismissed')!)).toEqual(['a'])

    // A restart reads the dismissals back.
    vi.resetModules()
    ;(await import('../platform')).configurePlatform({ app: { announcements } } as unknown as PlatformApi)
    const { useAnnouncements: fresh } = await import('./announcementStore')
    await fresh.getState().refresh()
    expect(fresh.getState().shown.map((a) => a.id)).toEqual(['b'])
  })

  it('keeps what it shows when the server can’t be reached', async () => {
    await useAnnouncements.getState().refresh()
    answer = null
    await useAnnouncements.getState().refresh()
    expect(useAnnouncements.getState().shown).toHaveLength(2)
  })

  it('still works when storage is unavailable', async () => {
    storage.setItem.mockImplementationOnce(() => {
      throw new Error('QuotaExceededError')
    })
    await useAnnouncements.getState().refresh()
    expect(() => useAnnouncements.getState().dismiss('a')).not.toThrow()
    expect(useAnnouncements.getState().shown.map((a) => a.id)).toEqual(['b'])
  })
})

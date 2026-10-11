import type { ShownAnnouncement } from '@ekagram/contract/constants'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configurePlatform, type PlatformApi } from '../platform'
import { ANNOUNCEMENT_POLL_MS, ANNOUNCEMENT_SETTLE_MS, useAnnouncements } from './announcementStore'

let answer: ShownAnnouncement[] | null
const announcements = vi.fn(async () => answer)
const notice = (id: string, kind: 'banner' | 'modal' = 'banner', version = 'v1'): ShownAnnouncement => ({
  id,
  version,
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

const ids = () => useAnnouncements.getState().shown.map((a) => a.id)

beforeEach(() => {
  vi.useFakeTimers()
  store.clear()
  answer = [notice('a'), notice('b', 'modal')]
  announcements.mockReset()
  announcements.mockImplementation(async () => answer)
  configurePlatform({ app: { announcements } } as unknown as PlatformApi)
  useAnnouncements.setState({ shown: [], dismissed: [] })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('announcements in the apps (#160)', () => {
  it('asks once start-up settles, then every 10 minutes', async () => {
    const stop = useAnnouncements.getState().start()
    // The account's status and then its plan arrive: still one ask.
    useAnnouncements.getState().audienceChanged()
    await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_SETTLE_MS / 2)
    useAnnouncements.getState().audienceChanged()
    await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_SETTLE_MS)
    expect(announcements).toHaveBeenCalledTimes(1)
    expect(ids()).toEqual(['a', 'b'])

    answer = [notice('c')]
    await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_POLL_MS)
    expect(ids()).toEqual(['c'])
    stop()
    await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_POLL_MS)
    expect(announcements).toHaveBeenCalledTimes(2)
  })

  it('remembers a dismissal on this device, across restarts', async () => {
    await useAnnouncements.getState().refresh()
    useAnnouncements.getState().dismiss(notice('a'))
    expect(ids()).toEqual(['b'])
    expect(JSON.parse(store.get('ekagram.announcements.dismissed')!)).toEqual(['a@v1'])

    // A restart reads the dismissals back.
    vi.resetModules()
    ;(await import('../platform')).configurePlatform({ app: { announcements } } as unknown as PlatformApi)
    const { useAnnouncements: fresh } = await import('./announcementStore')
    await fresh.getState().refresh()
    expect(fresh.getState().shown.map((a) => a.id)).toEqual(['b'])
  })

  it('shows an edited announcement again, even if the earlier version was dismissed', async () => {
    await useAnnouncements.getState().refresh()
    useAnnouncements.getState().dismiss(notice('a'))
    answer = [notice('a', 'banner', 'v2')]
    await useAnnouncements.getState().refresh()
    expect(ids()).toEqual(['a'])
  })

  it('drops what was shown for the previous account at once, and ignores its late answer', async () => {
    await useAnnouncements.getState().refresh()
    // An ask for the old account is in flight when it signs out.
    let late: (value: ShownAnnouncement[]) => void = () => {}
    announcements.mockImplementationOnce(() => new Promise((r) => (late = r)))
    const inFlight = useAnnouncements.getState().refresh()
    useAnnouncements.getState().audienceChanged()
    expect(ids()).toEqual([])
    late([notice('pro-only')])
    await inFlight
    expect(ids()).toEqual([])
    answer = [notice('free')]
    await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_SETTLE_MS)
    expect(ids()).toEqual(['free'])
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
    expect(() => useAnnouncements.getState().dismiss(notice('a'))).not.toThrow()
    expect(ids()).toEqual(['b'])
  })
})

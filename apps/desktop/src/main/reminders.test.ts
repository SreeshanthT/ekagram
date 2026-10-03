import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarEvent } from '@ekagram/contract'

const shown: { title: string; body: string }[] = []
const clickHandlers: (() => void)[] = []
vi.mock('electron', () => ({
  Notification: class {
    static isSupported = () => true
    constructor(private readonly options: { title: string; body: string }) {}
    on(event: string, handler: () => void) {
      if (event === 'click') clickHandlers.push(handler)
    }
    show() {
      shown.push({ title: this.options.title, body: this.options.body })
    }
  }
}))
vi.mock('../../resources/icon.png?asset', () => ({ default: 'icon.png' }))

const kv = new Map<string, string>()
let events: CalendarEvent[] = []
vi.mock('./db', () => ({
  getEvents: () => events,
  getKvValue: (key: string) => kv.get(key) ?? null,
  setKvValue: (key: string, value: string) => kv.set(key, value)
}))
vi.mock('./logger', () => ({ log: { error: vi.fn() } }))
const showMainWindow = vi.fn()
vi.mock('./windowManager', () => ({ showMainWindow }))

const event = (overrides: Partial<CalendarEvent>): CalendarEvent => ({
  id: 'e',
  title: 'Standup',
  notes: '',
  allDay: false,
  start: '2026-10-05T09:00',
  end: '2026-10-05T09:15',
  timeZone: 'UTC',
  rrule: null,
  exdates: [],
  recurringEventId: null,
  originalStart: null,
  reminders: [10],
  color: null,
  projectId: null,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  ...overrides
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-05T08:45:00Z'))
  shown.length = 0
  clickHandlers.length = 0
  kv.clear()
  events = [event({})]
})

afterEach(async () => {
  const { stopReminders } = await import('./reminders')
  stopReminders()
  vi.useRealTimers()
})

describe('desktop reminders', () => {
  it('notify within a minute of the reminder’s time, once, and open the app on click', async () => {
    const { startReminders } = await import('./reminders')
    startReminders()
    await vi.advanceTimersByTimeAsync(4 * 60_000) // 08:49
    expect(shown).toEqual([])
    await vi.advanceTimersByTimeAsync(60_000 + 20_000) // past 08:50, within a check
    expect(shown).toEqual([{ title: 'Standup', body: expect.stringMatching(/^In 10 minutes · /) }])
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(shown).toHaveLength(1)
    clickHandlers[0]()
    expect(showMainWindow).toHaveBeenCalled()
  })

  it('remember where checking got to, so a restart repeats nothing', async () => {
    const { startReminders, stopReminders } = await import('./reminders')
    // The app last checked at 08:49 and starts again at 08:50:30: the 08:50 reminder still comes.
    kv.set('reminders.checkedTo', String(Date.parse('2026-10-05T08:49:00Z')))
    vi.setSystemTime(new Date('2026-10-05T08:50:30Z'))
    startReminders()
    expect(shown).toHaveLength(1)
    stopReminders()
    startReminders()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(shown).toHaveLength(1)
    expect(Number(kv.get('reminders.checkedTo'))).toBeGreaterThan(Date.parse('2026-10-05T08:50:30Z'))
  })
})

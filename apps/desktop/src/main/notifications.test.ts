import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionCompleteEvent } from '@ekagram/contract'

const isSupported = vi.fn()
const show = vi.fn()
// Arrow functions can't be `new`-ed, so the mock constructor has to be a real `function`.
const NotificationMock = vi.fn(function (this: { show: typeof show }) {
  this.show = show
})
// @ts-expect-error - test-only static, not part of the mocked constructor's type
NotificationMock.isSupported = isSupported

vi.mock('electron', () => ({ Notification: NotificationMock }))

beforeEach(() => {
  vi.clearAllMocks()
})

function makeEvent(overrides: Partial<SessionCompleteEvent> = {}): SessionCompleteEvent {
  return { completedPhase: 'work', nextPhase: 'shortBreak', linkedTaskId: null, ...overrides }
}

describe('notifyPhaseComplete', () => {
  it('does nothing when notifications are unsupported', async () => {
    isSupported.mockReturnValue(false)
    const { notifyPhaseComplete } = await import('./notifications')

    notifyPhaseComplete(makeEvent())

    expect(NotificationMock).not.toHaveBeenCalled()
  })

  it('shows a notification naming the completed and next phase', async () => {
    isSupported.mockReturnValue(true)
    const { notifyPhaseComplete } = await import('./notifications')

    notifyPhaseComplete(makeEvent({ completedPhase: 'work', nextPhase: 'shortBreak' }))

    expect(NotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Focus session complete',
        body: 'Next up: Short break',
        silent: true
      })
    )
    expect(show).toHaveBeenCalled()
  })

  it('labels break phases correctly too', async () => {
    isSupported.mockReturnValue(true)
    const { notifyPhaseComplete } = await import('./notifications')

    notifyPhaseComplete(makeEvent({ completedPhase: 'longBreak', nextPhase: 'work' }))

    expect(NotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Long break session complete', body: 'Next up: Focus' })
    )
  })
})

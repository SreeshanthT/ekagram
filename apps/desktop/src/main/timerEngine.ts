import { TimerHost } from '@ekagram/core'
import { addFocusSession, getSettings, incrementCompletedPomodoro } from './db'
import { log } from './logger'

/**
 * The timer in the main process, so the clock stays accurate even when windows are hidden or the
 * renderer is throttled. The hosting logic is shared with the web (TimerHost in @ekagram/core); this
 * supplies the desktop's settings, its SQLite saves and its log.
 */
export class TimerEngine extends TimerHost {
  constructor() {
    super({
      getSettings: () => getSettings(),
      incrementCompletedPomodoro: (taskId) => incrementCompletedPomodoro(taskId),
      addFocusSession: (focus) => addFocusSession(focus),
      onError: (message, err) => log.error(message, err)
    })
  }
}

export const timerEngine = new TimerEngine()

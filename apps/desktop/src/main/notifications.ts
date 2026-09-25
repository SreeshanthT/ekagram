import { Notification } from 'electron'
import type { SessionCompleteEvent } from '@ekagram/contract'
import icon from '../../resources/icon.png?asset'

const PHASE_LABEL: Record<SessionCompleteEvent['completedPhase'], string> = {
  work: 'Focus',
  shortBreak: 'Short break',
  longBreak: 'Long break'
}

/** Native OS notification for a completed phase - noticed even with audio muted or no window
 *  focused, unlike the in-app chime (useTimerSounds.ts). silent: true avoids a double "ding" on
 *  top of that chime. */
export function notifyPhaseComplete(event: SessionCompleteEvent): void {
  if (!Notification.isSupported()) return

  new Notification({
    title: `${PHASE_LABEL[event.completedPhase]} session complete`,
    body: `Next up: ${PHASE_LABEL[event.nextPhase]}`,
    icon,
    silent: true
  }).show()
}

import { useTranslation } from 'react-i18next'
import { useTimerState } from './hooks/useTimerState'
import { platform } from './platform'
import { TimerFlipClock } from './components/timer/TimerFlipClock'
import { CloseIcon, CollapseIcon, PauseIcon, PlayIcon } from './components/shared/icons'
import './styles/focus.css'

const PHASE_LABEL_KEY: Record<string, string> = {
  work: 'common.phase.work',
  shortBreak: 'common.phase.shortBreak',
  longBreak: 'common.phase.longBreak'
}

export function FocusApp() {
  const { t } = useTranslation()
  const state = useTimerState()

  const handlePlayPause = () => {
    if (state.status === 'running') platform.timer.pause()
    else if (state.status === 'paused') platform.timer.resume()
    else platform.timer.start(state.linkedTaskId, state.linkedEventId ?? null)
  }

  // Opening the mini widget closes this focus window from the main process side —
  // keeps the two windows mutually exclusive regardless of which one triggers the switch.
  const handleCollapse = () => {
    platform.windows.openMini()
  }

  const colorVar =
    state.phase === 'work' ? 'var(--work)' : state.phase === 'shortBreak' ? 'var(--short-break)' : 'var(--long-break)'

  return (
    <div className="focus-page" style={{ ['--phase-color' as string]: colorVar }}>
      <div className="focus-titlebar">
        <span className="focus-phase-label">{t(PHASE_LABEL_KEY[state.phase])}</span>
        <div className="focus-titlebar-actions">
          {platform.capabilities.windows && (
            <button
              className="focus-icon-btn"
              onClick={handleCollapse}
              aria-label={t('focus.collapseToMini')}
              title={t('focus.collapseToMini')}
            >
              <CollapseIcon />
            </button>
          )}
          {/* A desktop focus window has the system's own close button in its title bar. */}
          {!platform.capabilities.windows && (
            <button
              className="focus-icon-btn"
              onClick={() => void platform.windows.closeFocus()}
              aria-label={t('focus.close')}
              title={t('focus.close')}
            >
              <CloseIcon />
            </button>
          )}
        </div>
      </div>

      <div className="focus-center">
        <TimerFlipClock totalSeconds={state.displaySeconds} />

        <button
          className="focus-play-pause"
          onClick={handlePlayPause}
          aria-label={state.status === 'running' ? t('focus.pause') : t('focus.play')}
        >
          {state.status === 'running' ? <PauseIcon /> : <PlayIcon />}
        </button>
      </div>
    </div>
  )
}

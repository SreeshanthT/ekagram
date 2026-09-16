import type { TimerCountMode, TimerStatus } from '@shared/types'
import { PauseIcon, PlayIcon, ResetIcon, SkipIcon } from '../shared/icons'
import { IconButton } from '../shared/IconButton'
import { formatShortcut } from '../../utils/platform'

interface TimerControlsProps {
  status: TimerStatus
  mode: TimerCountMode
  onStart: () => void
  onPause: () => void
  onResume: () => void
  onSkip: () => void
  onReset: () => void
}

// Mirrors the accelerators registered in src/main/globalShortcuts.ts.
const TOGGLE_SHORTCUT = formatShortcut('Ctrl+Alt+P')
const SKIP_SHORTCUT = formatShortcut('Ctrl+Alt+S')

export function TimerControls({ status, mode, onStart, onPause, onResume, onSkip, onReset }: TimerControlsProps) {
  const skipLabel = mode === 'countup' ? 'Finish' : 'Skip'

  return (
    <div className="timer-controls">
      {status !== 'idle' && (
        <IconButton label="Reset" onClick={onReset}>
          <ResetIcon />
        </IconButton>
      )}

      {status === 'idle' && (
        <button className="timer-pill-btn" onClick={onStart} title={`Start focusing (${TOGGLE_SHORTCUT})`}>
          <PlayIcon className="timer-pill-btn-icon" />
          Start focusing
        </button>
      )}
      {status === 'running' && (
        <button className="timer-pill-btn" onClick={onPause} title={`Pause (${TOGGLE_SHORTCUT})`}>
          <PauseIcon className="timer-pill-btn-icon" />
          Pause
        </button>
      )}
      {status === 'paused' && (
        <button className="timer-pill-btn" onClick={onResume} title={`Resume (${TOGGLE_SHORTCUT})`}>
          <PlayIcon className="timer-pill-btn-icon" />
          Resume
        </button>
      )}

      {status !== 'idle' && (
        <IconButton label={skipLabel} title={`${skipLabel} (${SKIP_SHORTCUT})`} onClick={onSkip}>
          <SkipIcon />
        </IconButton>
      )}
    </div>
  )
}

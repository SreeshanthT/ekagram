import { useTranslation } from 'react-i18next'
import type { TimerCountMode, TimerStatus } from '@ekagram/contract'
import { PauseIcon, PlayIcon, ResetIcon, SkipIcon } from '../shared/icons'
import { IconButton } from '../shared/IconButton'
import { formatShortcut } from '../../utils/platform'
import { platform } from '../../platform'

interface TimerControlsProps {
  status: TimerStatus
  mode: TimerCountMode
  onStart: () => void
  onPause: () => void
  onResume: () => void
  onSkip: () => void
  onReset: () => void
}

// Mirrors the accelerators registered in apps/desktop/src/main/globalShortcuts.ts.
const TOGGLE_SHORTCUT = formatShortcut('Ctrl+Alt+P')
const SKIP_SHORTCUT = formatShortcut('Ctrl+Alt+S')

/** "Label (Shortcut)" where the platform has global shortcuts, just the label elsewhere. */
function withShortcut(label: string, shortcut: string): string {
  return platform.capabilities.globalShortcuts ? `${label} (${shortcut})` : label
}

export function TimerControls({ status, mode, onStart, onPause, onResume, onSkip, onReset }: TimerControlsProps) {
  const { t } = useTranslation()
  const skipLabel = mode === 'countup' ? t('timer.finish') : t('timer.skip')

  return (
    <div className="timer-controls">
      {status !== 'idle' && (
        <IconButton label={t('timer.reset')} onClick={onReset}>
          <ResetIcon />
        </IconButton>
      )}

      {status === 'idle' && (
        <button
          className="timer-pill-btn"
          onClick={onStart}
          title={withShortcut(t('timer.startFocusing'), TOGGLE_SHORTCUT)}
        >
          <PlayIcon className="timer-pill-btn-icon" />
          {t('timer.startFocusing')}
        </button>
      )}
      {status === 'running' && (
        <button className="timer-pill-btn" onClick={onPause} title={withShortcut(t('timer.pause'), TOGGLE_SHORTCUT)}>
          <PauseIcon className="timer-pill-btn-icon" />
          {t('timer.pause')}
        </button>
      )}
      {status === 'paused' && (
        <button className="timer-pill-btn" onClick={onResume} title={withShortcut(t('timer.resume'), TOGGLE_SHORTCUT)}>
          <PlayIcon className="timer-pill-btn-icon" />
          {t('timer.resume')}
        </button>
      )}

      {status !== 'idle' && (
        <IconButton label={skipLabel} title={withShortcut(skipLabel, SKIP_SHORTCUT)} onClick={onSkip}>
          <SkipIcon />
        </IconButton>
      )}
    </div>
  )
}

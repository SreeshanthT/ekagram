import { useTranslation } from 'react-i18next'
import { ExpandIcon, HourglassIcon, MusicNoteIcon } from '../shared/icons'

interface QuickActionsRowProps {
  /** Omitted on platforms without a separate focus window - the button is hidden. */
  onFullscreen?: () => void
  onTimerMode: () => void
  /** An ambient sound is chosen (it plays during focus). */
  soundOn: boolean
  /** Opens the sound picker. */
  onSound: () => void
}

export function QuickActionsRow({ onFullscreen, onTimerMode, soundOn, onSound }: QuickActionsRowProps) {
  const { t } = useTranslation()

  return (
    <div className="quick-actions-row">
      {onFullscreen && (
        <button className="quick-action" onClick={onFullscreen}>
          <ExpandIcon />
          <span>{t('timer.quickActions.fullscreen')}</span>
        </button>
      )}
      <button className="quick-action" onClick={onTimerMode}>
        <HourglassIcon />
        <span>{t('timer.quickActions.timerMode')}</span>
      </button>
      <button className={`quick-action${soundOn ? ' active' : ''}`} onClick={onSound} aria-haspopup="dialog">
        <MusicNoteIcon />
        <span>{t('timer.quickActions.whiteNoise')}</span>
      </button>
    </div>
  )
}

import { useTranslation } from 'react-i18next'
import { ExpandIcon, HourglassIcon, SoundWaveIcon } from '../shared/icons'

interface QuickActionsRowProps {
  /** Omitted on platforms without a separate focus window - the button is hidden. */
  onFullscreen?: () => void
  onTimerMode: () => void
  whiteNoiseOn: boolean
  onToggleWhiteNoise: () => void
}

export function QuickActionsRow({ onFullscreen, onTimerMode, whiteNoiseOn, onToggleWhiteNoise }: QuickActionsRowProps) {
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
      <button className={`quick-action${whiteNoiseOn ? ' active' : ''}`} onClick={onToggleWhiteNoise}>
        <SoundWaveIcon />
        <span>{t('timer.quickActions.whiteNoise')}</span>
      </button>
    </div>
  )
}

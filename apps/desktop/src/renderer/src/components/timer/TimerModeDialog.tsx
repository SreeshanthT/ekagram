import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TimerCountMode } from '@ekagram/contract'
import { useModalDialog } from '../../hooks/useModalDialog'
import { CheckIcon } from '../shared/icons'

interface TimerModeDialogProps {
  currentMode: TimerCountMode
  workDurationMin: number
  onCancel: () => void
  onConfirm: (mode: TimerCountMode) => void
}

export function TimerModeDialog({ currentMode, workDurationMin, onCancel, onConfirm }: TimerModeDialogProps) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<TimerCountMode>(currentMode)
  const panelRef = useModalDialog<HTMLDivElement>(onCancel)

  useEffect(() => {
    setDraft(currentMode)
  }, [currentMode])

  const workLabel = `${String(workDurationMin).padStart(2, '0')}:00`

  return (
    <div className="timer-mode-overlay" onClick={onCancel}>
      <div
        ref={panelRef}
        className="timer-mode-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="timer-mode-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="timer-mode-title" id="timer-mode-title">
          {t('timer.modeDialog.title')}
        </h2>

        <button
          className={`timer-mode-option${draft === 'countdown' ? ' active' : ''}`}
          onClick={() => setDraft('countdown')}
        >
          <div className="timer-mode-option-head">
            <span className="timer-mode-option-range">
              {workLabel} <span className="timer-mode-arrow">→</span> 00:00
            </span>
            {draft === 'countdown' && <CheckIcon className="timer-mode-check" />}
          </div>
          <p>{t('timer.modeDialog.countdownDescription', { workLabel })}</p>
        </button>

        <button
          className={`timer-mode-option${draft === 'countup' ? ' active' : ''}`}
          onClick={() => setDraft('countup')}
        >
          <div className="timer-mode-option-head">
            <span className="timer-mode-option-range">
              00:00 <span className="timer-mode-arrow">→</span> ∞
            </span>
            {draft === 'countup' && <CheckIcon className="timer-mode-check" />}
          </div>
          <p>{t('timer.modeDialog.countupDescription')}</p>
        </button>

        <div className="timer-mode-actions">
          <button className="timer-mode-cancel" onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button className="timer-mode-ok" onClick={() => onConfirm(draft)}>
            {t('timer.modeDialog.ok')}
          </button>
        </div>
      </div>
    </div>
  )
}

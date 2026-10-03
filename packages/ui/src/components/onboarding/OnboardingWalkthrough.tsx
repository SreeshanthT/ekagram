import { useState, type ComponentType } from 'react'
import { useTranslation } from 'react-i18next'
import { useModalDialog } from '../../hooks/useModalDialog'
import { platform } from '../../platform'
import { Button } from '../shared/Button'
import { TimerIcon, ChecklistIcon, CollapseIcon, SettingsIcon } from '../shared/icons'
import './onboarding.css'

interface Slide {
  Icon: ComponentType<{ className?: string }>
  titleKey: string
  descriptionKey: string
  /** About the floating mini widget, which only the desktop has. */
  needsWindows?: boolean
}

const SLIDES: Slide[] = [
  { Icon: TimerIcon, titleKey: 'onboarding.slides.timer.title', descriptionKey: 'onboarding.slides.timer.description' },
  {
    Icon: ChecklistIcon,
    titleKey: 'onboarding.slides.tasks.title',
    descriptionKey: 'onboarding.slides.tasks.description'
  },
  {
    Icon: CollapseIcon,
    titleKey: 'onboarding.slides.widget.title',
    descriptionKey: 'onboarding.slides.widget.description',
    needsWindows: true
  },
  {
    Icon: SettingsIcon,
    titleKey: 'onboarding.slides.settings.title',
    descriptionKey: 'onboarding.slides.settings.description'
  }
]

interface OnboardingWalkthroughProps {
  onDone: () => void
}

export function OnboardingWalkthrough({ onDone }: OnboardingWalkthroughProps) {
  const { t } = useTranslation()
  const [step, setStep] = useState(0)
  const panelRef = useModalDialog<HTMLDivElement>(onDone)
  const slides = SLIDES.filter((s) => !s.needsWindows || platform.capabilities.windows)

  const isLast = step === slides.length - 1
  const slide = slides[step]

  return (
    <div className="onboarding-overlay">
      <div
        ref={panelRef}
        className="onboarding-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        tabIndex={-1}
      >
        <button type="button" className="onboarding-skip" onClick={onDone}>
          {t('onboarding.skip')}
        </button>

        <slide.Icon className="onboarding-icon" />
        <h2 id="onboarding-title">{t(slide.titleKey)}</h2>
        <p>{t(slide.descriptionKey)}</p>

        <div className="onboarding-dots">
          {slides.map((s, i) => (
            <span key={s.titleKey} className={`onboarding-dot${i === step ? ' active' : ''}`} />
          ))}
        </div>

        <div className="onboarding-actions">
          {step > 0 && (
            <Button variant="ghost" onClick={() => setStep((s) => s - 1)}>
              {t('onboarding.back')}
            </Button>
          )}
          <Button variant="primary" onClick={() => (isLast ? onDone() : setStep((s) => s + 1))}>
            {isLast ? t('onboarding.getStarted') : t('onboarding.next')}
          </Button>
        </div>
      </div>
    </div>
  )
}

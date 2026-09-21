import { useState, type ComponentType } from 'react'
import { useModalDialog } from '../../hooks/useModalDialog'
import { Button } from '../shared/Button'
import { TimerIcon, ChecklistIcon, CollapseIcon, SettingsIcon } from '../shared/icons'
import './onboarding.css'

interface Slide {
  Icon: ComponentType<{ className?: string }>
  title: string
  description: string
}

const SLIDES: Slide[] = [
  {
    Icon: TimerIcon,
    title: 'Focus with Pomodoro sessions',
    description: 'Start a session and Ekagram tracks your work and break cycles for you, one phase at a time.'
  },
  {
    Icon: ChecklistIcon,
    title: 'Organize your tasks',
    description:
      'Today, Tomorrow, This Week, Planned - plus Projects and Filters in the sidebar for cross-cutting views.'
  },
  {
    Icon: CollapseIcon,
    title: 'Stay focused anywhere',
    description:
      'Minimize the timer to a small floating widget that keeps a session running while you work in other apps.'
  },
  {
    Icon: SettingsIcon,
    title: 'Make it yours',
    description: 'Durations, sounds, dial backgrounds, and more - all in Settings, whenever you want to tune things.'
  }
]

interface OnboardingWalkthroughProps {
  onDone: () => void
}

export function OnboardingWalkthrough({ onDone }: OnboardingWalkthroughProps) {
  const [step, setStep] = useState(0)
  const panelRef = useModalDialog<HTMLDivElement>(onDone)

  const isLast = step === SLIDES.length - 1
  const slide = SLIDES[step]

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
          Skip
        </button>

        <slide.Icon className="onboarding-icon" />
        <h2 id="onboarding-title">{slide.title}</h2>
        <p>{slide.description}</p>

        <div className="onboarding-dots">
          {SLIDES.map((s, i) => (
            <span key={s.title} className={`onboarding-dot${i === step ? ' active' : ''}`} />
          ))}
        </div>

        <div className="onboarding-actions">
          {step > 0 && (
            <Button variant="ghost" onClick={() => setStep((s) => s - 1)}>
              Back
            </Button>
          )}
          <Button variant="primary" onClick={() => (isLast ? onDone() : setStep((s) => s + 1))}>
            {isLast ? 'Get Started' : 'Next'}
          </Button>
        </div>
      </div>
    </div>
  )
}

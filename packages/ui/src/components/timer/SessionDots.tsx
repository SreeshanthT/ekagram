import { useTranslation } from 'react-i18next'

interface SessionDotsProps {
  sessionsCompleted: number
  sessionsBeforeLongBreak: number
  color: string
}

export function SessionDots({ sessionsCompleted, sessionsBeforeLongBreak, color }: SessionDotsProps) {
  const { t } = useTranslation()
  const positionInCycle = sessionsCompleted % sessionsBeforeLongBreak
  return (
    <div
      className="session-dots"
      // An image of the progress to the long break; the label says it (aria-label needs a role).
      role="img"
      aria-label={t('timer.sessionDots', { position: positionInCycle, total: sessionsBeforeLongBreak })}
    >
      {Array.from({ length: sessionsBeforeLongBreak }).map((_, i) => (
        <span key={i} className="session-dot" style={{ background: i < positionInCycle ? color : undefined }} />
      ))}
    </div>
  )
}

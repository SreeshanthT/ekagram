import { useTranslation } from 'react-i18next'

interface StatsBarProps {
  estimatedMinutes: number
  tasksRemaining: number
  elapsedMinutes: number
  completedCount: number
}

export function StatsBar({ estimatedMinutes, tasksRemaining, elapsedMinutes, completedCount }: StatsBarProps) {
  const { t } = useTranslation()

  return (
    <div className="stats-bar">
      <div className="stats-tile">
        <span className="stats-value">
          {estimatedMinutes}
          <small>m</small>
        </span>
        <span className="stats-label">{t('todo.statsBar.estimatedTime')}</span>
      </div>
      <div className="stats-tile">
        <span className="stats-value">{tasksRemaining}</span>
        <span className="stats-label">{t('todo.statsBar.tasksToComplete')}</span>
      </div>
      <div className="stats-tile">
        <span className="stats-value">
          {elapsedMinutes}
          <small>m</small>
        </span>
        <span className="stats-label">{t('todo.statsBar.elapsedTime')}</span>
      </div>
      <div className="stats-tile">
        <span className="stats-value">{completedCount}</span>
        <span className="stats-label">{t('todo.statsBar.completedTasks')}</span>
      </div>
    </div>
  )
}

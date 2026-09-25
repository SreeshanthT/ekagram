import { useTranslation } from 'react-i18next'
import type { FocusSession, Task } from '@ekagram/contract'
import { formatFocusDuration } from '../../utils/time'
import { RecordsTimeline } from './RecordsTimeline'

interface TimerSidebarProps {
  todayFocusSeconds: number
  todaySessions: FocusSession[]
  todayTasks: Task[]
  onToggleTask: (id: string) => void
}

export function TimerSidebar({ todayFocusSeconds, todaySessions, todayTasks, onToggleTask }: TimerSidebarProps) {
  const { t } = useTranslation()

  return (
    <aside className="timer-sidebar">
      <div className="sidebar-card">
        <span className="sidebar-card-label">{t('timer.sidebar.focusTimeToday')}</span>
        <span className="sidebar-card-value">{formatFocusDuration(todayFocusSeconds)}</span>
      </div>

      <div className="sidebar-card">
        <span className="sidebar-card-label">{t('timer.sidebar.today')}</span>
        {todayTasks.length === 0 ? (
          <p className="sidebar-empty">{t('timer.sidebar.noTasksToday')}</p>
        ) : (
          <ul className="sidebar-task-list">
            {todayTasks.slice(0, 5).map((task) => (
              <li key={task.id}>
                <button
                  className="sidebar-task-checkbox"
                  onClick={() => onToggleTask(task.id)}
                  aria-label={t('timer.sidebar.toggleComplete')}
                />
                <span>{task.title}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="sidebar-card">
        <span className="sidebar-card-label">{t('timer.sidebar.todaysFocusRecords')}</span>
        <RecordsTimeline sessions={todaySessions} />
      </div>
    </aside>
  )
}

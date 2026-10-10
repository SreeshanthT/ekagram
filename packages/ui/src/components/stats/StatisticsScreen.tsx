import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { navigate, useRoute } from '../../routing/navigation'
import { useTasks } from '../../hooks/useTasks'
import { useSessionStore } from '../../state/sessionStore'
import { useProjectStore } from '../../state/projectStore'
import { useEventStore } from '../../state/eventStore'
import { StarIcon } from '../shared/icons'
import {
  bestStreak,
  bucketTotals,
  currentStreak,
  focusTotalsByEvent,
  formatFocusDuration,
  pomodoroTotalsByProject,
  pomodoroTotalsByTask,
  streakBadges,
  taskCompletionRate,
  type StatsGranularity
} from '@ekagram/core'
import './stats.css'

const GRANULARITY_LABEL_KEY: Record<StatsGranularity, string> = {
  day: 'stats.granularity.day',
  week: 'stats.granularity.week',
  month: 'stats.granularity.month'
}
const GRANULARITIES: StatsGranularity[] = ['day', 'week', 'month']

/** Chart label for a stats bucket key: weekday for days, start date for weeks, month name for months. */
function bucketLabel(key: string, granularity: StatsGranularity): string {
  switch (granularity) {
    case 'day':
      return new Date(`${key}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short' })
    case 'week':
      return new Date(`${key}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    case 'month':
      return new Date(`${key}-01T00:00:00`).toLocaleDateString(undefined, { month: 'short' })
  }
}

export function StatisticsScreen() {
  const { t } = useTranslation()
  const { tasks } = useTasks()

  const sessions = useSessionStore((s) => s.sessions)
  const sessionsLoaded = useSessionStore((s) => s.loaded)
  const loadSessions = useSessionStore((s) => s.load)

  const projects = useProjectStore((s) => s.projects)
  const projectsLoaded = useProjectStore((s) => s.loaded)
  const loadProjects = useProjectStore((s) => s.load)

  const events = useEventStore((s) => s.events)
  const eventsLoaded = useEventStore((s) => s.loaded)
  const loadEvents = useEventStore((s) => s.load)

  useEffect(() => {
    if (!sessionsLoaded) loadSessions()
    if (!projectsLoaded) loadProjects()
    if (!eventsLoaded) void loadEvents()
  }, [sessionsLoaded, loadSessions, projectsLoaded, loadProjects, eventsLoaded, loadEvents])

  // The granularity is in the URL (#235): day without one.
  const granularity: StatsGranularity =
    useRoute((s) => (s.route.screen === 'stats' ? s.route.granularity : undefined)) ?? 'day'
  const setGranularity = (next: StatsGranularity) =>
    navigate({ screen: 'stats', ...(next !== 'day' ? { granularity: next } : {}) }, { replace: true })

  const focusBuckets = useMemo(() => bucketTotals(sessions, granularity), [sessions, granularity])
  const completionBuckets = useMemo(() => taskCompletionRate(tasks, granularity), [tasks, granularity])
  const taskTotals = useMemo(() => pomodoroTotalsByTask(tasks), [tasks])
  const projectTotals = useMemo(() => pomodoroTotalsByProject(tasks, projects), [tasks, projects])
  const streakCurrent = useMemo(() => currentStreak(sessions), [sessions])
  const streakBest = useMemo(() => bestStreak(sessions), [sessions])
  const badges = useMemo(() => streakBadges(sessions), [sessions])
  const eventTotals = useMemo(() => focusTotalsByEvent(sessions, events), [sessions, events])
  const timeBlockedSeconds = eventTotals.reduce((sum, e) => sum + e.totalSeconds, 0)
  const maxEventSeconds = Math.max(1, ...eventTotals.map((e) => e.totalSeconds))
  // Until the events have loaded, a missing title means "not known yet", not "deleted".
  const eventTitle = (title: string | null) => title ?? (eventsLoaded ? t('stats.deletedEvent') : '…')

  const hasSessions = sessions.length > 0
  const maxFocusSeconds = Math.max(1, ...focusBuckets.map((b) => b.totalSeconds))
  const totalFocusSeconds = focusBuckets.reduce((sum, b) => sum + b.totalSeconds, 0)

  return (
    <div className="screen screen-wide stats-screen">
      <h1 className="screen-title">{t('stats.title')}</h1>

      <div className="stats-bar">
        <div className="stats-tile">
          <span className="stats-value">{streakCurrent}</span>
          <span className="stats-label">{t('stats.currentStreak')}</span>
        </div>
        <div className="stats-tile">
          <span className="stats-value">{streakBest}</span>
          <span className="stats-label">{t('stats.bestStreak')}</span>
        </div>
        <div className="stats-tile">
          <span className="stats-value">{tasks.filter((task) => task.completed).length}</span>
          <span className="stats-label">{t('stats.tasksCompleted')}</span>
        </div>
        <div className="stats-tile">
          <span className="stats-value">{formatFocusDuration(timeBlockedSeconds)}</span>
          <span className="stats-label">{t('stats.timeBlocked')}</span>
        </div>
      </div>

      <section className="stats-section">
        <h2>{t('stats.streakBadges')}</h2>
        <div className="stats-badges">
          {badges.map((badge) => (
            <div
              key={badge.threshold}
              className={`stats-badge${badge.unlocked ? ' unlocked' : ''}`}
              title={
                badge.unlocked
                  ? t('stats.badgeUnlocked', { threshold: badge.threshold })
                  : t('stats.badgeLocked', { threshold: badge.threshold })
              }
            >
              <StarIcon className="stats-badge-icon" filled={badge.unlocked} />
              <span className="stats-badge-label">{t('stats.badgeDaysUnit', { threshold: badge.threshold })}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="stats-section">
        <div className="stats-section-header">
          <h2>{t('stats.focusTime', { total: formatFocusDuration(totalFocusSeconds) })}</h2>
          <div className="stats-granularity-toggle">
            {GRANULARITIES.map((g) => (
              <button
                key={g}
                className={granularity === g ? 'active' : ''}
                onClick={() => setGranularity(g)}
                aria-pressed={granularity === g}
              >
                {t(GRANULARITY_LABEL_KEY[g])}
              </button>
            ))}
          </div>
        </div>
        {hasSessions ? (
          <div className="stats-chart">
            {focusBuckets.map((b) => (
              <div className="stats-chart-col" key={b.key}>
                <div
                  className="stats-chart-bar"
                  style={{ height: `${(b.totalSeconds / maxFocusSeconds) * 100}%` }}
                  title={formatFocusDuration(b.totalSeconds)}
                />
                <span className="stats-chart-label">{bucketLabel(b.key, granularity)}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="stats-empty">{t('stats.noSessions')}</p>
        )}
      </section>

      <section className="stats-section">
        <h2>{t('stats.taskCompletionRate')}</h2>
        <div className="stats-chart">
          {completionBuckets.map((b) => (
            <div className="stats-chart-col" key={b.key}>
              <div
                className="stats-chart-bar stats-chart-bar-alt"
                style={{ height: `${b.total > 0 ? (b.completed / b.total) * 100 : 0}%` }}
                title={
                  b.total > 0
                    ? t('stats.completedOfTotal', { completed: b.completed, total: b.total })
                    : t('stats.noTasksDue')
                }
              />
              <span className="stats-chart-label">{bucketLabel(b.key, granularity)}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="stats-section">
        <h2>{t('stats.pomodorosCompletedVsEstimated')}</h2>
        {taskTotals.length > 0 ? (
          <div className="stats-rows">
            {taskTotals.map((task) => (
              <div className="stats-row" key={task.id}>
                <span className="stats-row-label" title={task.name}>
                  {task.name}
                </span>
                <div className="stats-row-bar-track">
                  <div
                    className="stats-row-bar"
                    style={{
                      width: `${task.estimated > 0 ? Math.min(100, (task.completed / task.estimated) * 100) : 0}%`
                    }}
                  />
                </div>
                <span className="stats-row-value">
                  {task.completed}/{task.estimated}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="stats-empty">{t('stats.noTasksYet')}</p>
        )}
      </section>

      <section className="stats-section">
        <h2>{t('stats.focusByEvent')}</h2>
        {eventTotals.length > 0 ? (
          <div className="stats-rows">
            {eventTotals.map((e) => (
              <div className="stats-row" key={e.id}>
                <span className="stats-row-label" title={eventTitle(e.title)}>
                  {eventTitle(e.title)}
                </span>
                <div className="stats-row-bar-track">
                  <div className="stats-row-bar" style={{ width: `${(e.totalSeconds / maxEventSeconds) * 100}%` }} />
                </div>
                <span className="stats-row-value">{formatFocusDuration(e.totalSeconds)}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="stats-empty">{t('stats.noTimeBlocked')}</p>
        )}
      </section>

      <section className="stats-section">
        <h2>{t('stats.pomodorosByProject')}</h2>
        {projectTotals.length > 0 ? (
          <div className="stats-rows">
            {projectTotals.map((p) => (
              <div className="stats-row" key={p.id}>
                <span className="stats-row-label" title={p.name ?? t('todo.form.noProject')}>
                  {p.name ?? t('todo.form.noProject')}
                </span>
                <div className="stats-row-bar-track">
                  <div
                    className="stats-row-bar"
                    style={{ width: `${p.estimated > 0 ? Math.min(100, (p.completed / p.estimated) * 100) : 0}%` }}
                  />
                </div>
                <span className="stats-row-value">
                  {p.completed}/{p.estimated}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="stats-empty">{t('stats.noTasksYet')}</p>
        )}
      </section>
    </div>
  )
}

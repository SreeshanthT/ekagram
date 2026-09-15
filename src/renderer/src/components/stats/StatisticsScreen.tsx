import { useEffect, useMemo, useState } from 'react'
import { useTasks } from '../../hooks/useTasks'
import { useSessionStore } from '../../state/sessionStore'
import { useProjectStore } from '../../state/projectStore'
import { formatFocusDuration } from '../../utils/time'
import { StarIcon } from '../shared/icons'
import {
  bestStreak,
  bucketTotals,
  currentStreak,
  pomodoroTotalsByProject,
  pomodoroTotalsByTask,
  streakBadges,
  taskCompletionRate,
  type StatsGranularity
} from '../../utils/stats'
import './stats.css'

const GRANULARITY_LABEL: Record<StatsGranularity, string> = { day: 'Day', week: 'Week', month: 'Month' }
const GRANULARITIES: StatsGranularity[] = ['day', 'week', 'month']

export function StatisticsScreen() {
  const { tasks } = useTasks()

  const sessions = useSessionStore((s) => s.sessions)
  const sessionsLoaded = useSessionStore((s) => s.loaded)
  const loadSessions = useSessionStore((s) => s.load)

  const projects = useProjectStore((s) => s.projects)
  const projectsLoaded = useProjectStore((s) => s.loaded)
  const loadProjects = useProjectStore((s) => s.load)

  useEffect(() => {
    if (!sessionsLoaded) loadSessions()
    if (!projectsLoaded) loadProjects()
  }, [sessionsLoaded, loadSessions, projectsLoaded, loadProjects])

  const [granularity, setGranularity] = useState<StatsGranularity>('day')

  const focusBuckets = useMemo(() => bucketTotals(sessions, granularity), [sessions, granularity])
  const completionBuckets = useMemo(() => taskCompletionRate(tasks, granularity), [tasks, granularity])
  const taskTotals = useMemo(() => pomodoroTotalsByTask(tasks), [tasks])
  const projectTotals = useMemo(() => pomodoroTotalsByProject(tasks, projects), [tasks, projects])
  const streakCurrent = useMemo(() => currentStreak(sessions), [sessions])
  const streakBest = useMemo(() => bestStreak(sessions), [sessions])
  const badges = useMemo(() => streakBadges(sessions), [sessions])

  const hasSessions = sessions.length > 0
  const maxFocusSeconds = Math.max(1, ...focusBuckets.map((b) => b.totalSeconds))
  const totalFocusSeconds = focusBuckets.reduce((sum, b) => sum + b.totalSeconds, 0)

  return (
    <div className="screen screen-wide stats-screen">
      <h1 className="screen-title">Statistics</h1>

      <div className="stats-bar">
        <div className="stats-tile">
          <span className="stats-value">{streakCurrent}</span>
          <span className="stats-label">Current Streak</span>
        </div>
        <div className="stats-tile">
          <span className="stats-value">{streakBest}</span>
          <span className="stats-label">Best Streak</span>
        </div>
        <div className="stats-tile">
          <span className="stats-value">{tasks.filter((t) => t.completed).length}</span>
          <span className="stats-label">Tasks Completed</span>
        </div>
      </div>

      <section className="stats-section">
        <h2>Streak badges</h2>
        <div className="stats-badges">
          {badges.map((badge) => (
            <div
              key={badge.threshold}
              className={`stats-badge${badge.unlocked ? ' unlocked' : ''}`}
              title={
                badge.unlocked
                  ? `${badge.label} — unlocked`
                  : `${badge.label} — reach a ${badge.threshold}-day streak to unlock`
              }
            >
              <StarIcon className="stats-badge-icon" filled={badge.unlocked} />
              <span className="stats-badge-label">{badge.threshold}d</span>
            </div>
          ))}
        </div>
      </section>

      <section className="stats-section">
        <div className="stats-section-header">
          <h2>Focus time ({formatFocusDuration(totalFocusSeconds)} total)</h2>
          <div className="stats-granularity-toggle">
            {GRANULARITIES.map((g) => (
              <button
                key={g}
                className={granularity === g ? 'active' : ''}
                onClick={() => setGranularity(g)}
                aria-pressed={granularity === g}
              >
                {GRANULARITY_LABEL[g]}
              </button>
            ))}
          </div>
        </div>
        {hasSessions ? (
          <div className="stats-chart">
            {focusBuckets.map((b, i) => (
              <div className="stats-chart-col" key={i}>
                <div
                  className="stats-chart-bar"
                  style={{ height: `${(b.totalSeconds / maxFocusSeconds) * 100}%` }}
                  title={formatFocusDuration(b.totalSeconds)}
                />
                <span className="stats-chart-label">{b.label}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="stats-empty">No focus sessions yet.</p>
        )}
      </section>

      <section className="stats-section">
        <h2>Task completion rate</h2>
        <div className="stats-chart">
          {completionBuckets.map((b, i) => (
            <div className="stats-chart-col" key={i}>
              <div
                className="stats-chart-bar stats-chart-bar-alt"
                style={{ height: `${b.total > 0 ? (b.completed / b.total) * 100 : 0}%` }}
                title={b.total > 0 ? `${b.completed}/${b.total} completed` : 'No tasks due'}
              />
              <span className="stats-chart-label">{b.label}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="stats-section">
        <h2>Pomodoros: completed vs. estimated</h2>
        {taskTotals.length > 0 ? (
          <div className="stats-rows">
            {taskTotals.map((t) => (
              <div className="stats-row" key={t.id}>
                <span className="stats-row-label" title={t.name}>
                  {t.name}
                </span>
                <div className="stats-row-bar-track">
                  <div
                    className="stats-row-bar"
                    style={{ width: `${t.estimated > 0 ? Math.min(100, (t.completed / t.estimated) * 100) : 0}%` }}
                  />
                </div>
                <span className="stats-row-value">
                  {t.completed}/{t.estimated}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="stats-empty">No tasks yet.</p>
        )}
      </section>

      <section className="stats-section">
        <h2>Pomodoros by project</h2>
        {projectTotals.length > 0 ? (
          <div className="stats-rows">
            {projectTotals.map((p) => (
              <div className="stats-row" key={p.id}>
                <span className="stats-row-label" title={p.name}>
                  {p.name}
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
          <p className="stats-empty">No tasks yet.</p>
        )}
      </section>
    </div>
  )
}

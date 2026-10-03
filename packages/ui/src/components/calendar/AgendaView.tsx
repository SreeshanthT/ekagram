import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { Task } from '@ekagram/contract'
import type { Occurrence } from '@ekagram/core'
import { onDay } from './calendarModel'

interface AgendaViewProps {
  days: string[]
  occurrences: Occurrence[]
  tasks: Task[]
  zone: string
  today: string
  label: (o: Occurrence) => string
  timeLabel: (ms: number) => string
  onOpen: (o: Occurrence) => void
  onToggleTask: (id: string) => void
}

/** The agenda (#143): the coming days that have something on, as a list (the narrow-screen view). */
export function AgendaView({
  days,
  occurrences,
  tasks,
  zone,
  today,
  label,
  timeLabel,
  onOpen,
  onToggleTask
}: AgendaViewProps) {
  const { t, i18n } = useTranslation()
  const groups = useMemo(
    () =>
      days
        .map((date) => ({
          date,
          items: onDay(occurrences, date, zone),
          tasks: tasks.filter((task) => task.dueDate === date && !task.completed)
        }))
        .filter((g) => g.items.length > 0 || g.tasks.length > 0),
    [days, occurrences, tasks, zone]
  )
  const heading = (date: string) =>
    new Intl.DateTimeFormat(i18n.language, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
      new Date(`${date}T12:00:00Z`)
    )

  if (groups.length === 0) return <p className="calendar-empty">{t('calendar.agendaEmpty')}</p>
  return (
    <div className="agenda-view">
      {groups.map(({ date, items, tasks: due }) => (
        <section key={date} className={`agenda-day${date === today ? ' today' : ''}`} aria-label={heading(date)}>
          <h3>{date === today ? t('calendar.today') : heading(date)}</h3>
          <ul>
            {items.map((o) => (
              <li key={`${o.event.id}-${o.occurrenceKey ?? ''}`}>
                <button type="button" className="agenda-item" onClick={() => onOpen(o)}>
                  <span className="agenda-dot" style={o.event.color ? { background: o.event.color } : undefined} />
                  <span className="agenda-time">
                    {o.allDay ? t('calendar.allDay') : `${timeLabel(o.startMs)} – ${timeLabel(o.endMs)}`}
                  </span>
                  <span className="agenda-title">{label(o)}</span>
                </button>
              </li>
            ))}
            {due.map((task) => (
              <li key={task.id}>
                <label className="calendar-task agenda-task">
                  <input type="checkbox" checked={task.completed} onChange={() => onToggleTask(task.id)} />
                  <span>{task.title}</span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

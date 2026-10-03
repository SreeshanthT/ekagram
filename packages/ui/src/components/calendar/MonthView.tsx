import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Task } from '@ekagram/contract'
import type { Occurrence } from '@ekagram/core'
import { daysBetween, onDay, weekdayOf } from './calendarModel'

/** Items a day shows before "+N more". */
const SHOWN = 3
const WEEKDAY_KEYS = ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su'] as const

interface MonthViewProps {
  days: string[]
  /** The month shown (YYYY-MM): days outside it are dimmed. */
  month: string
  occurrences: Occurrence[]
  tasks: Task[]
  zone: string
  today: string
  label: (o: Occurrence) => string
  timeLabel: (ms: number) => string
  onOpen: (o: Occurrence) => void
  onOpenDay: (date: string) => void
  onCreateOn: (date: string) => void
  /** Dragged to another day: moved by whole days. */
  onMoveDays: (o: Occurrence, days: number) => void
  onToggleTask: (id: string) => void
}

/** The month view (#143): whole weeks, each day with its first few events and the tasks due. Drag an
 *  event to another day to move it. */
export function MonthView(props: MonthViewProps) {
  const {
    days,
    month,
    occurrences,
    tasks,
    zone,
    today,
    label,
    timeLabel,
    onOpen,
    onOpenDay,
    onCreateOn,
    onMoveDays,
    onToggleTask
  } = props
  const { t, i18n } = useTranslation()
  /** The occurrence being dragged, and the day it was picked up from (a multi-day event shows on
   *  several: it moves by the days between the one grabbed and the one dropped on). */
  const [dragging, setDragging] = useState<{ occurrence: Occurrence; from: string } | null>(null)
  const [over, setOver] = useState<string | null>(null)

  const cells = useMemo(
    () =>
      days.map((date) => ({
        date,
        items: onDay(occurrences, date, zone),
        tasks: tasks.filter((task) => task.dueDate === date)
      })),
    [days, occurrences, tasks, zone]
  )
  const longDate = (date: string) =>
    new Intl.DateTimeFormat(i18n.language, { dateStyle: 'full', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`))

  return (
    <div className="month-view">
      <div className="month-view-weekdays" aria-hidden>
        {WEEKDAY_KEYS.map((key) => (
          <span key={key}>{t(`calendar.weekdayShort.${key}`)}</span>
        ))}
      </div>
      <div className="month-view-grid" role="grid" aria-label={t('calendar.view.month')}>
        {cells.map(({ date, items, tasks: due }) => {
          const hidden = Math.max(0, items.length + due.length - SHOWN)
          const shownItems = items.slice(0, SHOWN)
          const shownTasks = due.slice(0, Math.max(0, SHOWN - shownItems.length))
          return (
            <div
              key={date}
              role="gridcell"
              className={[
                'month-view-cell',
                date.slice(0, 7) !== month ? 'outside' : '',
                date === today ? 'today' : '',
                over === date ? 'drop' : '',
                weekdayOf(date) >= 5 ? 'weekend' : ''
              ]
                .filter(Boolean)
                .join(' ')}
              onDoubleClick={(e) => e.target === e.currentTarget && onCreateOn(date)}
              onDragOver={(e) => {
                if (!dragging) return
                e.preventDefault()
                setOver(date)
              }}
              onDragLeave={() => setOver((o) => (o === date ? null : o))}
              onDrop={(e) => {
                e.preventDefault()
                setOver(null)
                if (!dragging) return
                const shift = daysBetween(dragging.from, date)
                setDragging(null)
                if (shift !== 0) onMoveDays(dragging.occurrence, shift)
              }}
            >
              <button
                type="button"
                className="month-view-date"
                aria-label={longDate(date)}
                onClick={() => onOpenDay(date)}
              >
                {Number(date.slice(8, 10))}
              </button>
              {shownItems.map((o) => (
                <button
                  key={`${o.event.id}-${o.occurrenceKey ?? ''}`}
                  type="button"
                  draggable
                  className={`calendar-chip${o.allDay ? '' : ' timed'}`}
                  style={o.event.color ? ({ '--chip': o.event.color } as React.CSSProperties) : undefined}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', o.event.id)
                    setDragging({ occurrence: o, from: date })
                  }}
                  onDragEnd={() => setDragging(null)}
                  onClick={() => onOpen(o)}
                >
                  {!o.allDay && <span className="calendar-chip-time">{timeLabel(o.startMs)}</span>}
                  <span>{label(o)}</span>
                </button>
              ))}
              {shownTasks.map((task) => (
                <label key={task.id} className={`calendar-task${task.completed ? ' done' : ''}`}>
                  <input type="checkbox" checked={task.completed} onChange={() => onToggleTask(task.id)} />
                  <span>{task.title}</span>
                </label>
              ))}
              {hidden > 0 && (
                <button type="button" className="month-view-more" onClick={() => onOpenDay(date)}>
                  {t('calendar.more', { count: hidden })}
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

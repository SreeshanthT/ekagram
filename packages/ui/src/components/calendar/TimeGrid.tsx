import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { Task } from '@ekagram/contract'
import { instantToWallTime, wallTimeToInstant, type Occurrence } from '@ekagram/core'
import { addDays, layoutDay, layoutFocus, minutesIn, onDay, type FocusBlock } from './calendarModel'

/** A pixel height per minute (an hour is 48px); moves and new events snap to 15 minutes. */
const PX_PER_MIN = 0.8
const SNAP = 15
const snap = (minutes: number) => Math.round(minutes / SNAP) * SNAP
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
/** A press that moves less than this is a click. */
const CLICK_SLOP = 4
/** The strip down each day's left edge where completed focus sessions are drawn (#145); events sit
 *  to its right, so focus during an event stays visible beside it. */
const FOCUS_GUTTER = 6
/** An event's horizontal place in the space beside the focus strip. */
const across = (fraction: number) => `calc(${FOCUS_GUTTER}px + (100% - ${FOCUS_GUTTER}px) * ${fraction})`

type Drag =
  | { kind: 'create'; date: string; from: number; to: number }
  | {
      kind: 'move'
      occurrence: Occurrence
      x0: number
      y0: number
      dayShift: number
      minuteShift: number
      moved: boolean
    }
  | { kind: 'resize'; occurrence: Occurrence; y0: number; minuteShift: number; moved: boolean }

interface TimeGridProps {
  days: string[]
  occurrences: Occurrence[]
  /** Completed focus sessions to show alongside the events. */
  focus: FocusBlock[]
  tasks: Task[]
  zone: string
  today: string
  label: (o: Occurrence) => string
  timeLabel: (ms: number) => string
  onOpen: (o: Occurrence) => void
  onCreate: (start: string, end: string, allDay: boolean) => void
  /** Moved by a number of minutes (from its start), and/or made longer or shorter. */
  onMove: (o: Occurrence, minutes: number, lengthMinutes: number) => void
  onOpenDay: (date: string) => void
  onToggleTask: (id: string) => void
}

/** The hours' gutter, then a column per day. Their sizes are calendar.css's: narrower on a tablet,
 *  and on a phone every day fits the width, no sideways scrolling (#249). */
const columnsFor = (days: number) =>
  `var(--time-grid-gutter, 56px) repeat(${days}, minmax(var(--time-grid-day-min, 96px), 1fr))`

/** Week and day views (#143): all-day items on top, then a 24-hour grid per day. Drag on a day to
 *  make an event, drag an event to move it (across days too), drag its bottom edge to resize it. */
export function TimeGrid(props: TimeGridProps) {
  const {
    days,
    occurrences,
    focus,
    tasks,
    zone,
    today,
    label,
    timeLabel,
    onOpen,
    onCreate,
    onMove,
    onOpenDay,
    onToggleTask
  } = props
  const { t, i18n } = useTranslation()
  const [drag, setDrag] = useState<Drag | null>(null)
  /** The click that ends a drag isn't a click on the event. */
  const justDragged = useRef(false)
  const columnsRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  // Open at the working day, not midnight.
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 7 * 60 * PX_PER_MIN
  }, [])

  const perDay = useMemo(
    () =>
      days.map((date) => {
        const occ = onDay(occurrences, date, zone)
        return {
          date,
          allDay: occ.filter((o) => o.allDay),
          placed: layoutDay(occ, date, zone, SNAP),
          focused: layoutFocus(focus, date, zone),
          tasks: tasks.filter((task) => task.dueDate === date)
        }
      }),
    [days, occurrences, focus, tasks, zone]
  )

  /** Minutes after midnight under the pointer in a day column. */
  const minuteAt = (e: { clientY: number }, column: HTMLElement) =>
    clamp((e.clientY - column.getBoundingClientRect().top) / PX_PER_MIN, 0, 24 * 60)
  const columnWidth = () => {
    const first = columnsRef.current?.querySelector<HTMLElement>('.time-grid-column')
    return first?.getBoundingClientRect().width ?? 1
  }

  const startCreate = (e: ReactPointerEvent<HTMLDivElement>, date: string) => {
    if (e.button !== 0 || e.target !== e.currentTarget) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const m = snap(minuteAt(e, e.currentTarget))
    setDrag({ kind: 'create', date, from: m, to: m })
  }
  const startMove = (e: ReactPointerEvent<HTMLElement>, occurrence: Occurrence) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    setDrag({ kind: 'move', occurrence, x0: e.clientX, y0: e.clientY, dayShift: 0, minuteShift: 0, moved: false })
  }
  const startResize = (e: ReactPointerEvent<HTMLElement>, occurrence: Occurrence) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    setDrag({ kind: 'resize', occurrence, y0: e.clientY, minuteShift: 0, moved: false })
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    if (!drag) return
    if (drag.kind === 'create') {
      // The column the drag began in has the pointer captured, so it's the event's target.
      const column = (e.target as HTMLElement).closest<HTMLElement>('.time-grid-column')
      if (column) setDrag({ ...drag, to: snap(minuteAt(e, column)) })
    } else if (drag.kind === 'move') {
      const moved = drag.moved || Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > CLICK_SLOP
      const dayShift = days.length > 1 ? Math.round((e.clientX - drag.x0) / columnWidth()) : 0
      setDrag({ ...drag, moved, dayShift, minuteShift: snap((e.clientY - drag.y0) / PX_PER_MIN) })
    } else {
      const moved = drag.moved || Math.abs(e.clientY - drag.y0) > CLICK_SLOP
      setDrag({ ...drag, moved, minuteShift: snap((e.clientY - drag.y0) / PX_PER_MIN) })
    }
  }

  const onPointerUp = () => {
    const d = drag
    setDrag(null)
    if (!d) return
    if (d.kind === 'create') {
      const from = Math.min(d.from, d.to)
      let to = Math.max(d.from, d.to)
      if (to - from < SNAP) to = Math.min(24 * 60, from + 60) // a click makes an hour-long event
      const wall = (m: number) =>
        m >= 24 * 60
          ? `${addDays(d.date, 1)}T00:00`
          : `${d.date}T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
      onCreate(wall(from), wall(to), false)
    } else if (d.kind === 'move') {
      // A press without a move is a click: the click handler opens the event (as it does for screen
      // readers and keyboards, which send clicks without pointer events).
      if (!d.moved) return
      justDragged.current = true
      // Moved in the viewer's wall time (a day across a DST change is still a day).
      const startWall = instantToWallTime(d.occurrence.startMs, zone)
      const target = `${addDays(startWall.slice(0, 10), d.dayShift)}${startWall.slice(10)}`
      const targetMs = wallTimeToInstant(target, zone) + d.minuteShift * 60_000
      const minutes = Math.round((targetMs - d.occurrence.startMs) / 60_000)
      if (minutes !== 0) onMove(d.occurrence, minutes, 0)
    } else {
      if (!d.moved) return
      justDragged.current = true
      const length = (d.occurrence.endMs - d.occurrence.startMs) / 60_000
      const change = Math.max(SNAP - length, d.minuteShift)
      if (change !== 0) onMove(d.occurrence, 0, change)
    }
  }

  const dayFormat = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { weekday: 'short', day: 'numeric', timeZone: 'UTC' }),
    [i18n.language]
  )
  const dayName = (date: string) => dayFormat.format(new Date(`${date}T12:00:00Z`))
  const hours = Array.from({ length: 24 }, (_, h) => h)
  // The grid's hours are wall-clock hours of the day, whatever the zone.
  const hourFormat = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { hour: 'numeric', timeZone: 'UTC' }),
    [i18n.language]
  )
  const hourLabel = (h: number) => hourFormat.format(new Date(Date.UTC(2026, 0, 1, h)))

  return (
    <div
      className="time-grid"
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => setDrag(null)}
    >
      <div className="time-grid-head" style={{ gridTemplateColumns: columnsFor(days.length) }}>
        <div className="time-grid-corner" />
        {perDay.map(({ date, allDay, tasks: due }) => (
          <div key={date} className={`time-grid-day${date === today ? ' today' : ''}`}>
            <button type="button" className="time-grid-day-name" onClick={() => onOpenDay(date)}>
              {dayName(date)}
            </button>
            <div className="time-grid-all-day" aria-label={t('calendar.allDayOn', { date: dayName(date) })}>
              {allDay.map((o) => (
                <button
                  key={`${o.event.id}-${o.occurrenceKey ?? ''}`}
                  type="button"
                  className="calendar-chip"
                  style={o.event.color ? { background: o.event.color } : undefined}
                  onClick={() => onOpen(o)}
                >
                  {label(o)}
                </button>
              ))}
              {due.map((task) => (
                <label key={task.id} className={`calendar-task${task.completed ? ' done' : ''}`}>
                  <input type="checkbox" checked={task.completed} onChange={() => onToggleTask(task.id)} />
                  <span>{task.title}</span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="time-grid-scroll" ref={scrollRef}>
        <div
          className="time-grid-body"
          ref={columnsRef}
          style={{
            gridTemplateColumns: columnsFor(days.length),
            height: 24 * 60 * PX_PER_MIN
          }}
        >
          <div className="time-grid-hours" aria-hidden>
            {hours.map((h) => (
              <span key={h} style={{ top: h * 60 * PX_PER_MIN }}>
                {h === 0 ? '' : hourLabel(h)}
              </span>
            ))}
          </div>
          {perDay.map(({ date, placed, focused }) => (
            <div
              key={date}
              className={`time-grid-column${date === today ? ' today' : ''}`}
              data-date={date}
              onPointerDown={(e) => startCreate(e, date)}
            >
              {focused.map(({ block, top, height }) => (
                <div
                  key={block.id}
                  className="time-grid-focus"
                  role="img"
                  aria-label={block.label}
                  title={block.label}
                  style={{
                    top: top * PX_PER_MIN,
                    height: height * PX_PER_MIN,
                    width: FOCUS_GUTTER - 1,
                    background: block.color ?? undefined
                  }}
                />
              ))}
              {placed.map((p) => {
                const o = p.occurrence
                const isDragged = drag && drag.kind !== 'create' && drag.occurrence === o
                const shiftTop = isDragged && drag.kind === 'move' ? drag.minuteShift : 0
                const shiftHeight = isDragged && drag.kind === 'resize' ? drag.minuteShift : 0
                const shiftX =
                  isDragged && drag.kind === 'move' ? `translateX(${drag.dayShift * columnWidth()}px)` : undefined
                return (
                  <button
                    key={`${o.event.id}-${o.occurrenceKey ?? ''}`}
                    type="button"
                    className={`time-grid-event${isDragged ? ' dragging' : ''}${p.columns > 2 ? ' narrow' : ''}`}
                    style={{
                      top: (p.top + shiftTop) * PX_PER_MIN,
                      height: Math.max(SNAP, p.height + shiftHeight) * PX_PER_MIN,
                      left: across(p.column / p.columns),
                      width: `calc((100% - ${FOCUS_GUTTER}px) / ${p.columns})`,
                      transform: shiftX,
                      background: o.event.color ?? undefined
                    }}
                    onPointerDown={(e) => startMove(e, o)}
                    onClick={() => {
                      if (justDragged.current) justDragged.current = false
                      else onOpen(o)
                    }}
                    aria-label={`${label(o)}, ${timeLabel(o.startMs)} – ${timeLabel(o.endMs)}`}
                  >
                    <span className="time-grid-event-title">{label(o)}</span>
                    <span className="time-grid-event-time">
                      {timeLabel(o.startMs)} – {timeLabel(o.endMs)}
                    </span>
                    <span className="time-grid-event-resize" aria-hidden onPointerDown={(e) => startResize(e, o)} />
                  </button>
                )
              })}
              {drag?.kind === 'create' && drag.date === date && (
                <div
                  className="time-grid-new"
                  style={{
                    left: FOCUS_GUTTER,
                    top: Math.min(drag.from, drag.to) * PX_PER_MIN,
                    height: Math.max(SNAP, Math.abs(drag.to - drag.from)) * PX_PER_MIN
                  }}
                />
              )}
              {date === today && <NowLine zone={zone} />}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/** A line at the current time in today's column, moved along every minute. */
function NowLine({ zone }: { zone: string }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return <div className="time-grid-now" style={{ top: minutesIn(now, zone) * PX_PER_MIN }} aria-hidden />
}

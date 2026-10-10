import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { closeTo, navigate, useRoute } from '../../routing/navigation'
import type { CalendarEvent, EventUpdate, NewEvent } from '@ekagram/contract'
import { expandEvents, formatFocusDuration, instantToWallTime, type Occurrence } from '@ekagram/core'
import { platform } from '../../platform'
import { useEventStore } from '../../state/eventStore'
import { useProjectStore } from '../../state/projectStore'
import { useSessionStore } from '../../state/sessionStore'
import { useTimerStore } from '../../state/timerStore'
import { useTaskStore } from '../../state/taskStore'
import { PlusIcon } from '../shared/icons'
import { AgendaView } from './AgendaView'
import { EventForm, ScopeDialog, draftFor, newDraft, type EventDraft, fieldsFromDraft } from './EventForm'
import { MonthView } from './MonthView'
import { TimeGrid } from './TimeGrid'
import {
  addDays,
  dateIn,
  isRecurring,
  movedTimes,
  planChange,
  planDelete,
  stepAnchor,
  type FocusBlock,
  viewDays,
  viewRange,
  viewerZone,
  type CalendarView,
  type EditScope,
  type EditStep
} from './calendarModel'
import './calendar.css'

const VIEWS: CalendarView[] = ['month', 'week', 'day', 'agenda']
const VIEW_KEY = 'ekagram.calendarView'

/** The view to open with: the last one used, or the agenda on a narrow screen. */
function initialView(): CalendarView {
  try {
    const saved = localStorage.getItem(VIEW_KEY) as CalendarView | null
    if (saved && VIEWS.includes(saved)) return saved
  } catch {
    // Storage can be unavailable (private windows): the default will do.
  }
  return typeof window !== 'undefined' && window.innerWidth < 700 ? 'agenda' : 'week'
}

type Dialog =
  | { kind: 'form'; draft: EventDraft; occurrence: Occurrence | null }
  | { kind: 'scope'; occurrence: Occurrence; changes: { start: string; end: string } }

interface CalendarScreenProps {
  /** A focus session was started for an event (#145): show the timer. */
  onFocusStarted?: () => void
}

/** The calendar (#143): events and tasks together, by month, week, day or as an agenda; completed
 *  focus sessions are shown in the week and day views (#145). */
export function CalendarScreen({ onFocusStarted }: CalendarScreenProps = {}) {
  const { t, i18n } = useTranslation()
  const zone = useMemo(() => viewerZone(), [])
  // Today moves on at midnight, with the screen open.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  const today = dateIn(now, zone)
  const events = useEventStore((s) => s.events)
  const loaded = useEventStore((s) => s.loaded)
  const loadFailed = useEventStore((s) => s.loadFailed)
  const load = useEventStore((s) => s.load)
  const tasks = useTaskStore((s) => s.tasks)
  const tasksLoaded = useTaskStore((s) => s.loaded)
  const loadTasks = useTaskStore((s) => s.load)
  const toggleTask = useTaskStore((s) => s.toggleComplete)
  const projects = useProjectStore((s) => s.projects)
  const projectsLoaded = useProjectStore((s) => s.loaded)
  const loadProjects = useProjectStore((s) => s.load)
  const sessions = useSessionStore((s) => s.sessions)
  const sessionsLoaded = useSessionStore((s) => s.loaded)
  const loadSessions = useSessionStore((s) => s.load)
  const timerStatus = useTimerStore((s) => s.state.status)
  const subscribeTimer = useTimerStore((s) => s.subscribe)

  // The view, its date and the event open in it: the URL (#235). Without a view, the one last used.
  const route = useRoute((s) => s.route)
  const here = route.screen === 'calendar' ? route : { screen: 'calendar' as const }
  const [defaultView] = useState<CalendarView>(initialView)
  const view: CalendarView = here.view ?? defaultView
  const anchor = here.date ?? today
  /** The place with these changes (the date only when it isn't today). */
  const at = (next: { view?: CalendarView; date?: string; event?: string | null; occurrence?: string | null }) => {
    const date = next.date ?? anchor
    const event = next.event === undefined ? here.event : (next.event ?? undefined)
    const occurrence = next.occurrence === undefined ? here.at : (next.occurrence ?? undefined)
    // The view only when it's chosen (or already in the URL): /calendar stays /calendar.
    const chosen = next.view ?? here.view
    return {
      screen: 'calendar' as const,
      ...(chosen ? { view: chosen } : {}),
      ...(date !== today ? { date } : {}),
      ...(event ? { event, ...(occurrence ? { at: occurrence } : {}) } : {})
    }
  }
  // Stepping through dates replaces; a new view is a new place.
  const setAnchor = (date: string) => navigate(at({ date }), { replace: true })
  const [dialog, setDialogState] = useState<Dialog | null>(null)
  /** Closes (or replaces) the dialog; an event that was open leaves the URL too. */
  const setDialog = (next: Dialog | null) => {
    setDialogState(next)
    if (next === null && here.event) closeTo(at({ event: null }))
  }

  useEffect(() => {
    if (!loaded) void load()
  }, [loaded, load])
  useEffect(() => {
    if (!tasksLoaded) void loadTasks()
  }, [tasksLoaded, loadTasks])
  useEffect(() => {
    if (!projectsLoaded) void loadProjects()
  }, [projectsLoaded, loadProjects])
  useEffect(() => {
    if (!sessionsLoaded) void loadSessions()
  }, [sessionsLoaded, loadSessions])
  // "Start focus" needs to know whether a session is already running.
  useEffect(() => subscribeTimer(), [subscribeTimer])

  /** The view last chosen, for when the calendar opens without one. */
  const rememberView = (v: CalendarView) => {
    try {
      localStorage.setItem(VIEW_KEY, v)
    } catch {
      // Not remembered; nothing else depends on it.
    }
  }
  const setView = (v: CalendarView) => {
    navigate(at({ view: v }))
    rememberView(v)
  }
  const openDay = (date: string) => {
    navigate(at({ view: 'day', date }))
    rememberView('day')
  }

  const days = useMemo(() => viewDays(view, anchor), [view, anchor])
  const range = useMemo(() => viewRange(days, zone), [days, zone])
  const occurrences = useMemo(() => expandEvents(events, { ...range, viewZone: zone }), [events, range, zone])
  const shownTasks = useMemo(
    () => tasks.filter((task) => task.dueDate >= days[0] && task.dueDate <= days[days.length - 1]),
    [tasks, days]
  )
  const byId = useMemo(() => new Map(events.map((e) => [e.id, e])), [events])
  const seriesOf = useCallback(
    (o: Occurrence): CalendarEvent | null => (o.seriesId ? (byId.get(o.seriesId) ?? null) : null),
    [byId]
  )
  const overridesOf = (series: CalendarEvent | null) =>
    series ? events.filter((e) => e.recurringEventId === series.id) : []
  /** The steps for a change to an occurrence, with its series and the series' overrides. */
  const changeSteps = (occurrence: Occurrence, changes: EventUpdate, scope: EditScope) => {
    const series = seriesOf(occurrence)
    return planChange(occurrence, series, overridesOf(series), changes, scope)
  }

  /** Completed focus sessions in view, named for the event (or task) they were for. */
  const focus = useMemo((): FocusBlock[] => {
    const taskTitle = new Map(tasks.map((task) => [task.id, task.title]))
    return sessions.flatMap((s) => {
      const startMs = Date.parse(s.startedAt)
      const endMs = startMs + s.durationSeconds * 1000
      if (!(endMs > range.from && startMs < range.to)) return []
      const event = s.eventId ? byId.get(s.eventId) : undefined
      const series = event?.recurringEventId ? byId.get(event.recurringEventId) : undefined
      const name = event?.title ?? (s.taskId ? taskTitle.get(s.taskId) : undefined)
      const duration = formatFocusDuration(s.durationSeconds)
      return [
        {
          id: s.id,
          startMs,
          endMs,
          label: name ? t('calendar.focusOn', { name, duration }) : t('calendar.focus', { duration }),
          color: event?.color ?? series?.color ?? null
        }
      ]
    })
  }, [sessions, tasks, byId, range, t])

  const startFocus = async (occurrence: Occurrence) => {
    // Closed in place (not by going Back): the timer opens next, and Back from it returns here.
    setDialogState(null)
    if (here.event) navigate(at({ event: null }), { replace: true })
    // A repeating event's focus is linked to the series, which outlives any one changed occurrence.
    if (await useTimerStore.getState().startForEvent(occurrence.seriesId ?? occurrence.event.id)) onFocusStarted?.()
  }

  const timeFormat = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { hour: 'numeric', minute: '2-digit', timeZone: zone }),
    [i18n.language, zone]
  )
  const timeLabel = useCallback((ms: number) => timeFormat.format(new Date(ms)), [timeFormat])
  const label = useCallback((o: Occurrence) => o.event.title, [])

  /** Carries out an edit's steps in order. */
  const run = async (steps: EditStep[]) => {
    const store = useEventStore.getState()
    for (const step of steps) {
      if (step.kind === 'update') await store.updateEvent(step.id, step.updates)
      else if (step.kind === 'create') await store.addEvent(step.input)
      else await store.removeEvent(step.id)
    }
  }

  const open = (occurrence: Occurrence) => {
    setDialogState({ kind: 'form', draft: draftFor(occurrence, seriesOf(occurrence)), occurrence })
    navigate(at({ event: occurrence.event.id, occurrence: occurrence.occurrenceKey }))
  }
  // An event the URL names (a refresh, a link, Forward): open it, once its occurrence is in view; one
  // that isn't there (deleted, or a stale link) leaves the URL. Back past it closes it.
  useEffect(() => {
    if (!here.event) {
      if (dialog?.kind === 'form' && dialog.occurrence) setDialogState(null)
      return
    }
    if (dialog?.kind === 'form' && dialog.occurrence?.event.id === here.event) return
    if (!loaded) return
    const found = occurrences.find(
      (o) => o.event.id === here.event && (!here.at || o.occurrenceKey === here.at || o.occurrenceKey === null)
    )
    if (found) setDialogState({ kind: 'form', draft: draftFor(found, seriesOf(found)), occurrence: found })
    else navigate(at({ event: null }), { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [here.event, here.at, loaded, occurrences])
  const create = (start: string, end: string, allDay: boolean) =>
    setDialog({ kind: 'form', draft: newDraft(start, end, allDay), occurrence: null })
  const move = (occurrence: Occurrence, changes: { start: string; end: string }) => {
    if (isRecurring(occurrence)) setDialog({ kind: 'scope', occurrence, changes })
    else void run(changeSteps(occurrence, changes, 'this'))
  }
  /** Whole days, in the event's own wall time (so a timed event keeps its time across a DST change). */
  const moveDays = (occurrence: Occurrence, n: number) => {
    if (occurrence.allDay) return move(occurrence, movedTimes(occurrence, n * 24 * 60))
    const zoneOf = occurrence.event.timeZone
    const shift = (ms: number) => {
      const wall = instantToWallTime(ms, zoneOf)
      return `${addDays(wall.slice(0, 10), n)}${wall.slice(10)}`
    }
    move(occurrence, { start: shift(occurrence.startMs), end: shift(occurrence.endMs) })
  }

  const save = async (fields: ReturnType<typeof fieldsFromDraft>, scope: EditScope) => {
    if (dialog?.kind !== 'form') return
    const occurrence = dialog.occurrence
    setDialog(null)
    // Reminders in the browser need its permission, asked for on this click.
    if ((fields.reminders?.length ?? 0) > 0) void platform.askNotificationPermission?.()
    if (!occurrence) {
      await useEventStore.getState().addEvent(fields as NewEvent)
      return
    }
    await run(changeSteps(occurrence, fields, scope))
  }
  const remove = async (scope: EditScope) => {
    if (dialog?.kind !== 'form' || !dialog.occurrence) return
    const occurrence = dialog.occurrence
    setDialog(null)
    await run(planDelete(occurrence, seriesOf(occurrence), scope))
  }

  /** The event open in the form, if any. */
  const formOccurrence = dialog?.kind === 'form' ? dialog.occurrence : null

  const title = useMemo(() => {
    const at = (date: string, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat(i18n.language, { ...options, timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`))
    if (view === 'month') return at(anchor, { month: 'long', year: 'numeric' })
    if (view === 'day') return at(anchor, { dateStyle: 'full' })
    const first = days[0]
    const last = days[days.length - 1]
    return `${at(first, { day: 'numeric', month: 'short' })} – ${at(last, { day: 'numeric', month: 'short', year: 'numeric' })}`
  }, [view, anchor, days, i18n.language])

  return (
    <div className="screen screen-wide calendar-screen">
      <div className="calendar-toolbar">
        <h1 className="screen-title">{t('calendar.title')}</h1>
        <div className="calendar-nav">
          <button type="button" className="btn btn-secondary" onClick={() => setAnchor(today)}>
            {t('calendar.today')}
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('calendar.previous')}
            onClick={() => setAnchor(stepAnchor(view, anchor, -1))}
          >
            ‹
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('calendar.next')}
            onClick={() => setAnchor(stepAnchor(view, anchor, 1))}
          >
            ›
          </button>
          <h2 className="calendar-range" aria-live="polite">
            {title}
          </h2>
        </div>
        <div className="calendar-views" role="group" aria-label={t('calendar.viewLabel')}>
          {VIEWS.map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              className={view === v ? 'active' : undefined}
              onClick={() => setView(v)}
            >
              {t(`calendar.view.${v}`)}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn btn-primary calendar-new"
          onClick={() =>
            create(
              `${view === 'month' || view === 'agenda' ? today : anchor}T09:00`,
              `${view === 'month' || view === 'agenda' ? today : anchor}T10:00`,
              false
            )
          }
        >
          <PlusIcon />
          {t('calendar.newEvent')}
        </button>
      </div>

      {loadFailed && !loaded ? (
        <div className="calendar-empty">
          <p>{t('calendar.loadFailed')}</p>
          <button type="button" className="btn btn-secondary" onClick={() => void load()}>
            {t('notes.retry')}
          </button>
        </div>
      ) : view === 'month' ? (
        <MonthView
          days={days}
          month={anchor.slice(0, 7)}
          occurrences={occurrences}
          tasks={shownTasks}
          zone={zone}
          today={today}
          label={label}
          timeLabel={timeLabel}
          onOpen={open}
          onOpenDay={openDay}
          onCreateOn={(date) => create(`${date}T09:00`, `${date}T10:00`, false)}
          onMoveDays={moveDays}
          onToggleTask={(id) => void toggleTask(id)}
        />
      ) : view === 'agenda' ? (
        <AgendaView
          days={days}
          occurrences={occurrences}
          tasks={shownTasks}
          zone={zone}
          today={today}
          label={label}
          timeLabel={timeLabel}
          onOpen={open}
          onToggleTask={(id) => void toggleTask(id)}
        />
      ) : (
        <TimeGrid
          days={days}
          occurrences={occurrences}
          focus={focus}
          tasks={shownTasks}
          zone={zone}
          today={today}
          label={label}
          timeLabel={timeLabel}
          onOpen={open}
          onCreate={create}
          onMove={(o, minutes, length) => move(o, movedTimes(o, minutes, length))}
          onOpenDay={openDay}
          onToggleTask={(id) => void toggleTask(id)}
        />
      )}

      {dialog?.kind === 'form' && (
        <EventForm
          initial={dialog.draft}
          initialRule={
            dialog.occurrence ? ((seriesOf(dialog.occurrence) ?? dialog.occurrence.event).rrule ?? null) : null
          }
          initialRuleStart={
            dialog.occurrence ? (seriesOf(dialog.occurrence) ?? dialog.occurrence.event).start : dialog.draft.startDate
          }
          editing={dialog.occurrence !== null}
          recurring={dialog.occurrence !== null && isRecurring(dialog.occurrence)}
          isOverride={dialog.occurrence?.event.recurringEventId != null}
          projects={projects}
          onSave={(fields, scope) => void save(fields, scope)}
          onDelete={dialog.occurrence ? (scope) => void remove(scope) : undefined}
          onStartFocus={formOccurrence ? () => void startFocus(formOccurrence) : undefined}
          focusBlocked={timerStatus === 'idle' ? null : t('calendar.form.focusRunning')}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'scope' && (
        <ScopeDialog
          onCancel={() => setDialog(null)}
          onChoose={(scope) => {
            const { occurrence, changes } = dialog
            setDialog(null)
            void run(changeSteps(occurrence, changes, scope))
          }}
        />
      )}
    </div>
  )
}

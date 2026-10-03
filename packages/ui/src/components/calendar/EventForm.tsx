import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { CalendarEvent, EventUpdate, Project } from '@ekagram/contract'
import { EVENT_TITLE_MAX_LENGTH, EVENT_NOTES_MAX_LENGTH } from '@ekagram/contract/constants'
import { eventProblems, isIsoDate } from '@ekagram/contract/event-rules'
import { reminderLeadUnit, type Occurrence } from '@ekagram/core'
import { useModalDialog } from '../../hooks/useModalDialog'
import {
  addDays,
  daysBetween,
  isEditableRule,
  repeatFromRule,
  weekdayOf,
  ruleFromRepeat,
  viewerZone,
  type EditScope,
  type RepeatForm
} from './calendarModel'

/** Reminder choices, in minutes before the start. */
const REMINDER_CHOICES = [0, 5, 10, 30, 60, 1440]
/** Event colors (null: the calendar's default). */
export const EVENT_COLORS = ['#3555db', '#2fbf8f', '#f98c5e', '#e64848', '#799ae3', '#b07cd8'] as const
const WEEKDAY_KEYS = ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su'] as const

/** Every zone the runtime knows (for the zone picker), with the viewer's and the event's first. */
function zoneChoices(...first: string[]): string[] {
  const all = typeof Intl.supportedValuesOf === 'function' ? (Intl.supportedValuesOf('timeZone') as string[]) : ['UTC']
  return [...new Set([...first, ...all])]
}

export interface EventDraft {
  title: string
  allDay: boolean
  startDate: string
  startTime: string
  endDate: string
  endTime: string
  timeZone: string
  repeat: RepeatForm
  reminders: number[]
  color: string | null
  projectId: string | null
  notes: string
}

/** The form's fields for a new event at a time (in the viewer's zone). */
export function newDraft(start: string, end: string, allDay: boolean): EventDraft {
  return {
    title: '',
    allDay,
    startDate: start.slice(0, 10),
    startTime: allDay ? '09:00' : start.slice(11, 16),
    endDate: allDay ? addDays(end.slice(0, 10), -1) : end.slice(0, 10),
    endTime: allDay ? '10:00' : end.slice(11, 16),
    timeZone: viewerZone(),
    repeat: repeatFromRule(null, start),
    reminders: allDay ? [] : [10],
    color: null,
    projectId: null,
    notes: ''
  }
}

/** The form's fields for an occurrence (its own times; the series' repeat). */
export function draftFor(occurrence: Occurrence, series: CalendarEvent | null): EventDraft {
  const e = occurrence.event
  const start = occurrence.occurrenceKey && series && e.id === series.id ? occurrence.occurrenceKey : e.start
  const length = daysBetween(e.start.slice(0, 10), e.end.slice(0, 10))
  const end = e.allDay
    ? addDays(start, length)
    : occurrence.occurrenceKey && series && e.id === series.id
      ? endFor(e, start)
      : e.end
  return {
    title: e.title,
    allDay: e.allDay,
    startDate: start.slice(0, 10),
    startTime: e.allDay ? '09:00' : start.slice(11, 16),
    // All-day ends are exclusive in storage; the form shows the last day.
    endDate: e.allDay ? addDays(end.slice(0, 10), -1) : end.slice(0, 10),
    endTime: e.allDay ? '10:00' : end.slice(11, 16),
    timeZone: e.timeZone,
    repeat: repeatFromRule((series ?? e).rrule, (series ?? e).start),
    reminders: e.reminders,
    color: e.color,
    projectId: e.projectId,
    notes: e.notes
  }
}

/** A timed event's end for an occurrence starting at `start`, keeping its length in wall time. */
function endFor(event: CalendarEvent, start: string): string {
  const ms = (t: string) => Date.parse(`${t}:00Z`)
  return new Date(ms(start) + (ms(event.end) - ms(event.start))).toISOString().slice(0, 16)
}

/** The event fields a draft stands for. */
export function fieldsFromDraft(d: EventDraft): EventUpdate & { start: string; end: string } {
  const start = d.allDay ? d.startDate : `${d.startDate}T${d.startTime}`
  const end = d.allDay ? addDays(d.endDate, 1) : `${d.endDate}T${d.endTime}`
  return {
    title: d.title.trim(),
    allDay: d.allDay,
    start,
    end,
    timeZone: d.timeZone,
    rrule: ruleFromRepeat(d.repeat, start),
    reminders: d.reminders,
    color: d.color,
    projectId: d.projectId,
    notes: d.notes
  }
}

interface EventFormProps {
  initial: EventDraft
  /** The event's rule as stored (and its start), for edits: kept unless the repeat is changed. */
  initialRule: string | null
  initialRuleStart: string
  /** Editing an occurrence of a repeating event: saving and deleting ask "this one or all?". */
  recurring: boolean
  /** Editing an override (one changed occurrence): its repeat belongs to the series. */
  isOverride: boolean
  editing: boolean
  projects: Project[]
  onSave: (fields: ReturnType<typeof fieldsFromDraft>, scope: EditScope) => void
  onDelete?: (scope: EditScope) => void
  /** Starts a focus session for this event (#145); absent for a new event. `focusBlocked` says why it
   *  can't start now (a session is already running). */
  onStartFocus?: () => void
  focusBlocked?: string | null
  onClose: () => void
}

/** The event dialog (#143): a new event, or a change to one (and to its repeat). */
export function EventForm({
  initial,
  initialRule,
  initialRuleStart,
  recurring,
  isOverride,
  editing,
  projects,
  onSave,
  onDelete,
  onStartFocus,
  focusBlocked = null,
  onClose
}: EventFormProps) {
  const { t } = useTranslation()
  const panelRef = useModalDialog<HTMLDivElement>(onClose)
  const [d, setD] = useState<EventDraft>(initial)
  const [problem, setProblem] = useState<string | null>(null)
  /** Whether the repeat was changed here: if not, an edit leaves the event's rule as it is (a rule
   *  from another app may say more than this editor can, and must not be rebuilt by a title change). */
  const [repeatTouched, setRepeatTouched] = useState(!editing)
  const [customRule, setCustomRule] = useState(editing && !isEditableRule(initialRule, initialRuleStart))
  const [asking, setAsking] = useState<null | 'save' | 'delete'>(null)
  const id = useId()
  const zones = useMemo(() => zoneChoices(initial.timeZone, viewerZone(), 'UTC'), [initial.timeZone])
  const set = (patch: Partial<EventDraft>) => {
    setD((prev) => ({ ...prev, ...patch }))
    setProblem(null)
  }
  const setRepeat = (patch: Partial<RepeatForm>) => {
    setRepeatTouched(true)
    set({ repeat: { ...d.repeat, ...patch } })
  }
  /** A new start date: a weekly repeat on just the old start's weekday moves to the new one. */
  const setStartDate = (startDate: string) => {
    const follows =
      d.repeat.weekdays.length === 1 && d.repeat.weekdays[0] === weekdayOf(d.startDate) && isIsoDate(startDate)
    set({ startDate, ...(follows ? { repeat: { ...d.repeat, weekdays: [weekdayOf(startDate)] } } : {}) })
  }
  const fields = () => {
    const all = fieldsFromDraft(d)
    if (!repeatTouched) delete all.rrule
    return all
  }

  /** The draft as a whole event, checked by the same rules as every store. */
  const check = (): string | null => {
    if (!d.title.trim()) return t('calendar.form.needTitle')
    const problems = eventProblems({
      id: 'draft',
      exdates: [],
      recurringEventId: null,
      originalStart: null,
      ...fieldsFromDraft(d),
      ...(repeatTouched ? {} : { rrule: initialRule })
    } as never)
    if (problems.length === 0) return null
    const p = problems[0]
    if (p.path === 'end') return t('calendar.form.endBeforeStart')
    return `${t('calendar.form.invalid')} (${p.path})`
  }

  const save = (scope: EditScope) => {
    const issue = check()
    if (issue) {
      setProblem(issue)
      setAsking(null)
      return
    }
    onSave(fields(), scope)
  }

  const reminderLabel = (minutes: number) => {
    const { unit, count } = reminderLeadUnit(minutes)
    return unit === 'now' ? t('calendar.reminder.atStart') : t(`calendar.reminder.${unit}`, { count })
  }
  /** Changed here and not saved: starting focus would close the form and lose it. */
  const dirty = d !== initial || (editing && repeatTouched)
  const repeatEditable = !isOverride
  const f = (name: string) => `${id}-${name}`

  return (
    <div className="calendar-dialog-overlay" onClick={onClose}>
      <div
        ref={panelRef}
        className="calendar-dialog event-form"
        role="dialog"
        aria-modal="true"
        aria-labelledby={f('heading')}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={f('heading')}>{t(editing ? 'calendar.form.editTitle' : 'calendar.form.newTitle')}</h2>

        {asking ? (
          <div className="event-form-scope" role="group" aria-label={t('calendar.scope.label')}>
            <p>{t(asking === 'save' ? 'calendar.scope.saveQuestion' : 'calendar.scope.deleteQuestion')}</p>
            <div className="event-form-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setAsking(null)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                autoFocus
                onClick={() => (asking === 'save' ? save('this') : onDelete?.('this'))}
              >
                {t('calendar.scope.this')}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => (asking === 'save' ? save('all') : onDelete?.('all'))}
              >
                {t('calendar.scope.all')}
              </button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (recurring) {
                const issue = check()
                if (issue) setProblem(issue)
                else setAsking('save')
              } else save('this')
            }}
          >
            <label className="event-form-field">
              <span>{t('calendar.form.title')}</span>
              <input
                value={d.title}
                maxLength={EVENT_TITLE_MAX_LENGTH}
                autoFocus
                onChange={(e) => set({ title: e.target.value })}
              />
            </label>

            <label className="event-form-check">
              <input type="checkbox" checked={d.allDay} onChange={(e) => set({ allDay: e.target.checked })} />
              <span>{t('calendar.form.allDay')}</span>
            </label>

            <div className="event-form-row">
              <label className="event-form-field">
                <span>{t('calendar.form.starts')}</span>
                <input type="date" value={d.startDate} required onChange={(e) => setStartDate(e.target.value)} />
              </label>
              {!d.allDay && (
                <label className="event-form-field">
                  <span className="sr-only">{t('calendar.form.startTime')}</span>
                  <input
                    type="time"
                    value={d.startTime}
                    required
                    onChange={(e) => set({ startTime: e.target.value })}
                  />
                </label>
              )}
            </div>
            <div className="event-form-row">
              <label className="event-form-field">
                <span>{t('calendar.form.ends')}</span>
                <input type="date" value={d.endDate} required onChange={(e) => set({ endDate: e.target.value })} />
              </label>
              {!d.allDay && (
                <label className="event-form-field">
                  <span className="sr-only">{t('calendar.form.endTime')}</span>
                  <input type="time" value={d.endTime} required onChange={(e) => set({ endTime: e.target.value })} />
                </label>
              )}
            </div>

            {!d.allDay && (
              <label className="event-form-field">
                <span>{t('calendar.form.timeZone')}</span>
                <select value={d.timeZone} onChange={(e) => set({ timeZone: e.target.value })}>
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {z.replace(/_/g, ' ')}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {repeatEditable && customRule && (
              <fieldset className="event-form-repeat">
                <legend>{t('calendar.form.repeat')}</legend>
                <p className="event-form-note">{t('calendar.repeat.custom')}</p>
                <button type="button" className="btn btn-secondary" onClick={() => setCustomRule(false)}>
                  {t('calendar.repeat.replace')}
                </button>
              </fieldset>
            )}
            {repeatEditable && !customRule && (
              <fieldset className="event-form-repeat">
                <legend>{t('calendar.form.repeat')}</legend>
                <div className="event-form-row">
                  <select
                    aria-label={t('calendar.form.repeat')}
                    value={d.repeat.frequency}
                    onChange={(e) => setRepeat({ frequency: e.target.value as RepeatForm['frequency'] })}
                  >
                    {(['none', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const).map((freq) => (
                      <option key={freq} value={freq}>
                        {t(`calendar.repeat.${freq}`)}
                      </option>
                    ))}
                  </select>
                  {d.repeat.frequency !== 'none' && (
                    <label className="event-form-inline">
                      <span>{t('calendar.repeat.every')}</span>
                      <input
                        type="number"
                        min={1}
                        max={999}
                        value={d.repeat.interval}
                        onChange={(e) => setRepeat({ interval: Math.max(1, Number(e.target.value) || 1) })}
                      />
                      <span>{t(`calendar.repeat.unit.${d.repeat.frequency}`, { count: d.repeat.interval })}</span>
                    </label>
                  )}
                </div>
                {d.repeat.frequency === 'WEEKLY' && (
                  <div className="event-form-weekdays" role="group" aria-label={t('calendar.repeat.onDays')}>
                    {WEEKDAY_KEYS.map((key, i) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={d.repeat.weekdays.includes(i)}
                        className={d.repeat.weekdays.includes(i) ? 'active' : undefined}
                        title={t(`calendar.weekday.${key}`)}
                        onClick={() =>
                          setRepeat({
                            weekdays: d.repeat.weekdays.includes(i)
                              ? d.repeat.weekdays.filter((w) => w !== i)
                              : [...d.repeat.weekdays, i]
                          })
                        }
                      >
                        {t(`calendar.weekdayShort.${key}`)}
                      </button>
                    ))}
                  </div>
                )}
                {d.repeat.frequency === 'MONTHLY' && (
                  <div className="event-form-row" role="radiogroup" aria-label={t('calendar.repeat.monthlyLabel')}>
                    {(['dayOfMonth', 'weekdayOfMonth'] as const).map((mode) => (
                      <label key={mode} className="event-form-check">
                        <input
                          type="radio"
                          name={f('monthly')}
                          checked={d.repeat.monthly === mode}
                          onChange={() => setRepeat({ monthly: mode })}
                        />
                        <span>{t(`calendar.repeat.${mode}`)}</span>
                      </label>
                    ))}
                  </div>
                )}
                {d.repeat.frequency !== 'none' && (
                  <div className="event-form-row" role="radiogroup" aria-label={t('calendar.repeat.endsLabel')}>
                    {(['never', 'on', 'after'] as const).map((ends) => (
                      <label key={ends} className="event-form-check">
                        <input
                          type="radio"
                          name={f('ends')}
                          checked={d.repeat.ends === ends}
                          onChange={() => setRepeat({ ends })}
                        />
                        <span>{t(`calendar.repeat.ends.${ends}`)}</span>
                      </label>
                    ))}
                    {d.repeat.ends === 'on' && (
                      <input
                        type="date"
                        aria-label={t('calendar.repeat.untilLabel')}
                        value={d.repeat.until}
                        onChange={(e) => setRepeat({ until: e.target.value })}
                      />
                    )}
                    {d.repeat.ends === 'after' && (
                      <input
                        type="number"
                        min={1}
                        max={9999}
                        aria-label={t('calendar.repeat.countLabel')}
                        value={d.repeat.count}
                        onChange={(e) => setRepeat({ count: Math.max(1, Number(e.target.value) || 1) })}
                      />
                    )}
                  </div>
                )}
              </fieldset>
            )}

            <fieldset className="event-form-reminders">
              <legend>{t('calendar.form.reminders')}</legend>
              <div className="event-form-chips">
                {REMINDER_CHOICES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={d.reminders.includes(m)}
                    className={d.reminders.includes(m) ? 'active' : undefined}
                    onClick={() =>
                      set({
                        reminders: d.reminders.includes(m)
                          ? d.reminders.filter((r) => r !== m)
                          : [...d.reminders, m].sort((a, b) => a - b).slice(0, 5)
                      })
                    }
                  >
                    {reminderLabel(m)}
                  </button>
                ))}
              </div>
            </fieldset>

            <div className="event-form-row">
              <div className="event-form-colors" role="radiogroup" aria-label={t('calendar.form.color')}>
                {[null, ...EVENT_COLORS].map((c) => (
                  <button
                    key={c ?? 'none'}
                    type="button"
                    role="radio"
                    aria-checked={d.color === c}
                    aria-label={c ?? t('calendar.form.defaultColor')}
                    className={`event-swatch${c === null ? ' default' : ''}`}
                    style={c ? { background: c } : undefined}
                    onClick={() => set({ color: c })}
                  />
                ))}
              </div>
              <label className="event-form-field">
                <span>{t('calendar.form.project')}</span>
                <select value={d.projectId ?? ''} onChange={(e) => set({ projectId: e.target.value || null })}>
                  <option value="">{t('calendar.form.noProject')}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="event-form-field">
              <span>{t('calendar.form.notes')}</span>
              <textarea
                rows={3}
                value={d.notes}
                maxLength={EVENT_NOTES_MAX_LENGTH}
                onChange={(e) => set({ notes: e.target.value })}
              />
            </label>

            {problem && (
              <p className="event-form-problem" role="alert">
                {problem}
              </p>
            )}

            <div className="event-form-actions">
              {editing && onDelete && (
                <button
                  type="button"
                  className="btn btn-ghost event-form-delete"
                  onClick={() => (recurring ? setAsking('delete') : onDelete('this'))}
                >
                  {t('calendar.form.delete')}
                </button>
              )}
              {editing && onStartFocus && (
                <button
                  type="button"
                  className="btn btn-secondary event-form-focus"
                  disabled={focusBlocked !== null || dirty}
                  title={focusBlocked ?? (dirty ? t('calendar.form.saveBeforeFocus') : undefined)}
                  onClick={onStartFocus}
                >
                  {t('calendar.form.startFocus')}
                </button>
              )}
              <button type="button" className="btn btn-secondary" onClick={onClose}>
                {t('common.cancel')}
              </button>
              <button type="submit" className="btn btn-primary">
                {t('calendar.form.save')}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

/** Asks whether a drag changes this occurrence only, or all of them. */
export function ScopeDialog({ onChoose, onCancel }: { onChoose: (scope: EditScope) => void; onCancel: () => void }) {
  const { t } = useTranslation()
  const panelRef = useModalDialog<HTMLDivElement>(onCancel)
  return (
    <div className="calendar-dialog-overlay" onClick={onCancel}>
      <div
        ref={panelRef}
        className="calendar-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('calendar.scope.label')}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <p>{t('calendar.scope.moveQuestion')}</p>
        <div className="event-form-actions">
          <button type="button" className="btn btn-secondary" onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn btn-secondary" autoFocus onClick={() => onChoose('this')}>
            {t('calendar.scope.this')}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onChoose('all')}>
            {t('calendar.scope.all')}
          </button>
        </div>
      </div>
    </div>
  )
}

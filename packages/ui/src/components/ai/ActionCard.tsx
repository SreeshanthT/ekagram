import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { AiAction } from '@ekagram/contract'
import { EVENT_TITLE_MAX_LENGTH, NOTE_TITLE_MAX_LENGTH, TASK_TITLE_MAX_LENGTH } from '@ekagram/contract/constants'
import type { Resolved, Unclear } from '../../ai/agentActions'
import { NoteMarkdown } from '../notes/NoteMarkdown'
import { Button } from '../shared/Button'
import { ConfirmDialog } from '../shared/ConfirmDialog'

// One action the assistant proposed (#229, #230), to look over, edit and apply - or dismiss. A delete
// needs its own confirmation; once applied, it can be undone (for a while).

export type CardState = 'proposed' | 'applying' | 'applied' | 'dismissed' | 'failed' | 'undoing' | 'undone'

export function ActionCard({
  resolved,
  state,
  canUndo,
  unclear,
  ready,
  onChange,
  onApply,
  onDismiss,
  onUndo
}: {
  resolved: Resolved
  state: CardState
  /** Undo is still offered (for a while after applying). */
  canUndo: boolean
  /** The person's words for days or times the app couldn't work out, by field: they're asked for. */
  unclear?: Unclear
  /** It can be applied as it stands. */
  ready: boolean
  /** The action as edited here. */
  onChange: (action: AiAction) => void
  onApply: () => void
  onDismiss: () => void
  onUndo: () => void
}) {
  const { t } = useTranslation()
  const [confirming, setConfirming] = useState(false)
  const { action } = resolved
  const editable = state === 'proposed' && resolved.ok
  const destructive = action.type.startsWith('delete_')
  const name = resolved.ok ? (resolved.task?.title ?? resolved.event?.title ?? resolved.note?.title) : undefined
  const subject = name || ('ref' in action ? action.ref : '')
  const heading = t(`ai.assistant.cards.${action.type}`, { title: subject })
  const set = (change: Record<string, unknown>) => onChange({ ...action, ...change } as AiAction)

  const text = (label: string, value: string, key: string, max: number) => (
    <label className="ai-card-field">
      <span>{label}</span>
      <input
        className="ai-card-input"
        value={value}
        maxLength={max}
        disabled={!editable}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </label>
  )
  const picker = (type: 'date' | 'time', label: string, value: string | undefined, key: string, was?: string) => (
    <label className="ai-card-field">
      <span>{label}</span>
      {was !== undefined && (
        <>
          <s className="ai-card-muted">{was || '—'}</s>→
        </>
      )}
      <input
        type={type}
        className="ai-card-input"
        value={value ?? ''}
        disabled={!editable}
        // Cleared, it stays on the card, empty (and the card can't be applied until it's filled in).
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </label>
  )

  const body = ((): ReactNode => {
    if (!resolved.ok) return <p className="ai-card-muted">{t(`ai.assistant.cards.why.${resolved.reason}`)}</p>
    switch (action.type) {
      case 'create_task':
        return (
          <div className="ai-card-fields">
            {text(t('ai.assistant.cards.title'), action.title, 'title', TASK_TITLE_MAX_LENGTH)}
            {picker('date', t('ai.assistant.cards.due'), action.dueDate, 'dueDate')}
            {action.project && (
              <p className="ai-card-muted">{t('ai.assistant.cards.project', { name: action.project })}</p>
            )}
            {!!action.subtasks?.length && (
              <ul className="ai-card-list">
                {action.subtasks.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            )}
          </div>
        )
      case 'update_task': {
        const task = resolved.task!
        const rows: [string, string, string][] = []
        if (action.completed !== undefined)
          rows.push([
            t('ai.assistant.cards.status'),
            t(task.completed ? 'ai.assistant.cards.done' : 'ai.assistant.cards.open'),
            t(action.completed ? 'ai.assistant.cards.done' : 'ai.assistant.cards.open')
          ])
        if (action.priority !== undefined)
          rows.push([t('ai.assistant.cards.priority'), task.priority ? '★' : '☆', action.priority ? '★' : '☆'])
        if (action.estimatedPomodoros !== undefined)
          rows.push([
            t('ai.assistant.cards.pomodoros'),
            String(task.estimatedPomodoros),
            String(action.estimatedPomodoros)
          ])
        if (action.notes !== undefined) rows.push([t('ai.assistant.cards.notes'), task.notes ?? '', action.notes])
        return (
          <div className="ai-card-fields">
            {action.title !== undefined &&
              text(t('ai.assistant.cards.title'), action.title, 'title', TASK_TITLE_MAX_LENGTH)}
            {action.dueDate !== undefined &&
              picker('date', t('ai.assistant.cards.due'), action.dueDate, 'dueDate', task.dueDate)}
            <Changes rows={rows} />
          </div>
        )
      }
      case 'create_event':
        return (
          <div className="ai-card-fields">
            {text(t('ai.assistant.cards.title'), action.title, 'title', EVENT_TITLE_MAX_LENGTH)}
            {picker('date', t('ai.assistant.cards.date'), action.date, 'date')}
            {action.start !== undefined ? (
              <div className="ai-card-row">
                {picker('time', t('ai.assistant.cards.from'), action.start, 'start')}
                {picker('time', t('ai.assistant.cards.to'), action.end, 'end')}
              </div>
            ) : (
              <p className="ai-card-muted">{t('ai.assistant.cards.allDay')}</p>
            )}
            {action.repeat && <p className="ai-card-muted">{t(`ai.assistant.cards.repeat.${action.repeat}`)}</p>}
            {action.reminderMinutes !== undefined && (
              <p className="ai-card-muted">{t('ai.assistant.cards.reminder', { count: action.reminderMinutes })}</p>
            )}
          </div>
        )
      case 'update_event': {
        const event = resolved.event!
        const wasDay = event.start.slice(0, 10)
        const wasTime = event.allDay
          ? t('ai.assistant.cards.allDay')
          : `${event.start.slice(11, 16)}–${event.end.slice(11, 16)}`
        return (
          <div className="ai-card-fields">
            {action.title !== undefined &&
              text(t('ai.assistant.cards.title'), action.title, 'title', EVENT_TITLE_MAX_LENGTH)}
            {action.date !== undefined && picker('date', t('ai.assistant.cards.date'), action.date, 'date', wasDay)}
            {action.start !== undefined && picker('time', t('ai.assistant.cards.from'), action.start, 'start', wasTime)}
            {action.end !== undefined && picker('time', t('ai.assistant.cards.to'), action.end, 'end')}
            {action.allDay !== undefined && (
              <p className="ai-card-muted">
                {t(action.allDay ? 'ai.assistant.cards.allDay' : 'ai.assistant.cards.timed')}
              </p>
            )}
            {event.rrule && <p className="ai-card-muted">{t('ai.assistant.cards.wholeSeries')}</p>}
          </div>
        )
      }
      case 'create_note':
        return (
          <div className="ai-card-fields">
            {text(t('ai.assistant.cards.title'), action.title, 'title', NOTE_TITLE_MAX_LENGTH)}
            <div className="ai-card-preview">
              <NoteMarkdown source={action.body} />
            </div>
          </div>
        )
      case 'update_note':
        return (
          <div className="ai-card-fields">
            {action.title !== undefined &&
              text(t('ai.assistant.cards.title'), action.title, 'title', NOTE_TITLE_MAX_LENGTH)}
            {action.body !== undefined && (
              <>
                <p className="ai-card-muted">{t('ai.assistant.cards.replacesBody')}</p>
                <div className="ai-card-preview">
                  <NoteMarkdown source={action.body} />
                </div>
              </>
            )}
            {action.append !== undefined && (
              <>
                <p className="ai-card-muted">{t('ai.assistant.cards.adds')}</p>
                <div className="ai-card-preview">
                  <NoteMarkdown source={action.append} />
                </div>
              </>
            )}
          </div>
        )
      case 'delete_task':
        return <p className="ai-card-muted">{t('ai.assistant.cards.deleteHint')}</p>
      case 'delete_event':
        return (
          <p className="ai-card-muted">
            {t(resolved.event?.rrule ? 'ai.assistant.cards.deleteSeriesHint' : 'ai.assistant.cards.deleteEventHint')}
          </p>
        )
      case 'delete_note':
        return <p className="ai-card-muted">{t('ai.assistant.cards.deleteNoteHint')}</p>
    }
  })()

  return (
    <article
      className={`ai-card${destructive ? ' destructive' : ''}${state === 'dismissed' || state === 'undone' ? ' faded' : ''}`}
      aria-label={heading}
    >
      <h4 className="ai-card-heading">{heading}</h4>
      {body}
      {unclear && !ready && state === 'proposed' && (
        <p className="ai-card-muted" role="status">
          {t('ai.assistant.cards.unclear', { words: Object.values(unclear).join('”, “') })}
        </p>
      )}
      <div className="ai-card-actions" aria-live="polite">
        {state === 'proposed' && resolved.ok && (
          <>
            <Button type="button" variant="ghost" onClick={onDismiss}>
              {t('ai.assistant.cards.dismiss')}
            </Button>
            <Button
              type="button"
              variant={destructive ? 'secondary' : 'primary'}
              disabled={!ready}
              onClick={() => (destructive ? setConfirming(true) : onApply())}
            >
              {destructive ? t('ai.assistant.cards.delete') : t('ai.assistant.cards.apply')}
            </Button>
          </>
        )}
        {state === 'applying' && <span className="ai-card-muted">{t('ai.assistant.cards.applying')}</span>}
        {state === 'applied' && (
          <>
            <span className="ai-card-done">{t('ai.assistant.cards.applied')}</span>
            {canUndo && (
              <Button type="button" variant="ghost" onClick={onUndo}>
                {t('ai.notes.undo')}
              </Button>
            )}
          </>
        )}
        {state === 'undoing' && <span className="ai-card-muted">{t('ai.assistant.cards.undoing')}</span>}
        {state === 'undone' && <span className="ai-card-muted">{t('ai.assistant.cards.undone')}</span>}
        {state === 'dismissed' && <span className="ai-card-muted">{t('ai.assistant.cards.dismissed')}</span>}
        {state === 'failed' && <span className="ai-breakdown-error">{t('ai.assistant.cards.failed')}</span>}
      </div>
      {confirming && (
        <ConfirmDialog
          title={heading}
          message={t('ai.assistant.cards.deleteConfirm')}
          confirmLabel={t('ai.assistant.cards.delete')}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false)
            onApply()
          }}
        />
      )}
    </article>
  )
}

/** A change's other fields: what they were, and what they'd be. */
function Changes({ rows }: { rows: [string, string, string][] }) {
  if (!rows.length) return null
  return (
    <dl className="ai-card-changes">
      {rows.map(([label, from, to]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            <s>{from || '—'}</s> → <strong>{to || '—'}</strong>
          </dd>
        </div>
      ))}
    </dl>
  )
}

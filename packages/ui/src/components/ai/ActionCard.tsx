import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AiAction } from '@ekagram/contract'
import { TASK_TITLE_MAX_LENGTH } from '@ekagram/contract/constants'
import type { Resolved } from '../../ai/agentActions'
import { Button } from '../shared/Button'
import { ConfirmDialog } from '../shared/ConfirmDialog'

// One action the assistant proposed (#229), to look over, edit and apply - or dismiss. A delete needs
// its own confirmation; once applied, it can be undone.

export type CardState = 'proposed' | 'applying' | 'applied' | 'dismissed' | 'failed' | 'undoing' | 'undone'

export function ActionCard({
  resolved,
  state,
  canUndo,
  unclearDay,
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
  /** The person's words for a day the app couldn't work out: a date is asked for. */
  unclearDay?: string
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
  const destructive = action.type === 'delete_task'

  const heading = (() => {
    switch (action.type) {
      case 'create_task':
        return t('ai.assistant.cards.createTask')
      case 'update_task':
        return t('ai.assistant.cards.updateTask', { title: resolved.ok ? resolved.task?.title : action.ref })
      case 'delete_task':
        return t('ai.assistant.cards.deleteTask', { title: resolved.ok ? resolved.task?.title : action.ref })
    }
  })()

  const body = (() => {
    if (!resolved.ok)
      return (
        <p className="ai-card-muted">
          {t(resolved.reason === 'repeating' ? 'ai.assistant.cards.repeating' : 'ai.assistant.cards.notFound')}
        </p>
      )
    switch (action.type) {
      case 'create_task':
        return (
          <div className="ai-card-fields">
            <input
              className="ai-card-input"
              value={action.title}
              maxLength={TASK_TITLE_MAX_LENGTH}
              disabled={!editable}
              aria-label={t('ai.assistant.cards.title')}
              onChange={(e) => onChange({ ...action, title: e.target.value })}
            />
            <label className="ai-card-field">
              <span>{t('ai.assistant.cards.due')}</span>
              <input
                type="date"
                className="ai-card-input"
                value={action.dueDate ?? ''}
                disabled={!editable}
                onChange={(e) => onChange({ ...action, dueDate: e.target.value || undefined })}
              />
            </label>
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
        const editableRows = (
          <>
            {action.title !== undefined && (
              <label className="ai-card-field">
                <span>{t('ai.assistant.cards.title')}</span>
                <input
                  className="ai-card-input"
                  value={action.title}
                  maxLength={TASK_TITLE_MAX_LENGTH}
                  disabled={!editable}
                  onChange={(e) => onChange({ ...action, title: e.target.value })}
                />
              </label>
            )}
            {(action.dueDate !== undefined || unclearDay) && (
              <label className="ai-card-field">
                <span>{t('ai.assistant.cards.due')}</span>
                <s className="ai-card-muted">{task.dueDate}</s>→
                <input
                  type="date"
                  className="ai-card-input"
                  value={action.dueDate ?? ''}
                  disabled={!editable}
                  onChange={(e) => e.target.value && onChange({ ...action, dueDate: e.target.value })}
                />
              </label>
            )}
          </>
        )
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
            {editableRows}
            {rows.length > 0 && (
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
            )}
          </div>
        )
      }
      case 'delete_task':
        return <p className="ai-card-muted">{t('ai.assistant.cards.deleteHint')}</p>
    }
  })()

  return (
    <article
      className={`ai-card${destructive ? ' destructive' : ''}${state === 'dismissed' || state === 'undone' ? ' faded' : ''}`}
      aria-label={heading}
    >
      <h4 className="ai-card-heading">{heading}</h4>
      {body}
      {unclearDay && !('dueDate' in action && action.dueDate) && state === 'proposed' && (
        <p className="ai-card-muted" role="status">
          {t('ai.assistant.cards.unclearDay', { words: unclearDay })}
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

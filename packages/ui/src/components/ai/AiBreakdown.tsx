import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AI_BREAKDOWN_MAX_SUBTASKS, TASK_TITLE_MAX_LENGTH } from '@ekagram/contract/constants'
import type { AiFailure } from '@ekagram/contract/ai-stream'
import { platform } from '../../platform'
import { useAiStore } from '../../state/aiStore'
import { Button } from '../shared/Button'
import './ai.css'

// Task breakdown (#148), in the task form: AI suggests subtasks with estimates, the person edits and
// picks them, and only what they accept is added (as ordinary subtasks, saved and synced with the task).

interface Suggestion {
  key: number
  title: string
  pomodoros: number
  include: boolean
}

export interface AcceptedBreakdown {
  titles: string[]
  /** The task's new estimate, if the person chose to take the suggested one. */
  estimate: number | null
}

/** The suggestions in an answer (checked by the API; read defensively all the same). */
export function suggestionsOf(value: unknown): Suggestion[] | null {
  const list = (value as { subtasks?: unknown } | null)?.subtasks
  if (!Array.isArray(list)) return null
  const suggestions = list
    .slice(0, AI_BREAKDOWN_MAX_SUBTASKS)
    .filter((s): s is { title: string; pomodoros: number } => typeof s?.title === 'string' && s.title.trim() !== '')
    .map((s, key) => ({
      key,
      title: s.title.trim().slice(0, TASK_TITLE_MAX_LENGTH),
      pomodoros: Number.isInteger(s.pomodoros) ? Math.min(8, Math.max(1, s.pomodoros)) : 1,
      include: true
    }))
  return suggestions.length > 0 ? suggestions : null
}

type State =
  | { phase: 'idle' }
  | { phase: 'asking' }
  | { phase: 'preview'; suggestions: Suggestion[] }
  | { phase: 'failed'; reason: AiFailure }

export function AiBreakdown({
  title,
  notes,
  existing,
  room,
  onAccept
}: {
  title: string
  notes: string
  /** The subtasks the task has, so they aren't suggested again. */
  existing: string[]
  /** How many more subtasks the task can take. */
  room: number
  onAccept: (accepted: AcceptedBreakdown) => void
}) {
  const { t } = useTranslation()
  const available = useAiStore((s) => s.status?.available ?? false)
  const known = useAiStore((s) => s.status !== null || s.failure !== null)
  const load = useAiStore((s) => s.load)
  const ensureConsent = useAiStore((s) => s.ensureConsent)
  const [state, setState] = useState<State>({ phase: 'idle' })
  const [setEstimate, setSetEstimate] = useState(false)
  const running = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!known) void load()
  }, [known, load])
  // Closing the form stops a request still running.
  useEffect(() => () => running.current?.abort(), [])

  if (!available) return null

  const ask = async () => {
    // One request at a time; and from the first click, so closing the form (or Stop) while consent is
    // still being checked means nothing is sent at all.
    if (running.current) return
    const abort = new AbortController()
    running.current = abort
    const agreed = await ensureConsent()
    if (abort.signal.aborted) return
    if (!agreed) {
      running.current = null
      return
    }
    setState({ phase: 'asking' })
    const result = await platform.ai.run(
      'breakdown',
      { title: title.trim(), notes: notes.trim() || undefined, existing: existing.length ? existing : undefined },
      { signal: abort.signal }
    )
    if (running.current !== abort) return
    running.current = null
    if (!result.ok) {
      setState(result.reason === 'cancelled' ? { phase: 'idle' } : { phase: 'failed', reason: result.reason })
      return
    }
    const suggestions = suggestionsOf(result.value)
    setState(suggestions ? { phase: 'preview', suggestions } : { phase: 'failed', reason: 'ai_invalid_output' })
  }

  const stop = () => {
    running.current?.abort()
    running.current = null
    setState({ phase: 'idle' })
  }

  if (state.phase === 'idle' || state.phase === 'asking') {
    const asking = state.phase === 'asking'
    return (
      <div className="ai-breakdown-bar">
        <Button
          type="button"
          variant="ghost"
          className="ai-breakdown-ask"
          disabled={asking || !title.trim()}
          onClick={() => void ask()}
        >
          {asking ? t('ai.breakdown.asking') : t('ai.breakdown.ask')}
        </Button>
        {asking && (
          <Button type="button" variant="ghost" onClick={stop}>
            {t('ai.stop')}
          </Button>
        )}
      </div>
    )
  }

  if (state.phase === 'failed') {
    return (
      <div className="ai-breakdown-bar" role="alert">
        <span className="ai-breakdown-error">{t(`ai.errors.${state.reason}`)}</span>
        <Button type="button" variant="ghost" onClick={() => void ask()}>
          {t('ai.retry')}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setState({ phase: 'idle' })}>
          {t('ai.breakdown.discard')}
        </Button>
      </div>
    )
  }

  const { suggestions } = state
  const update = (key: number, change: Partial<Suggestion>) =>
    setState({ phase: 'preview', suggestions: suggestions.map((s) => (s.key === key ? { ...s, ...change } : s)) })
  const chosen = suggestions.filter((s) => s.include && s.title.trim()).slice(0, room)
  const total = chosen.reduce((sum, s) => sum + Math.max(1, s.pomodoros), 0)

  return (
    <section className="ai-breakdown" aria-label={t('ai.breakdown.title')}>
      <p className="ai-breakdown-hint">{t('ai.breakdown.hint')}</p>
      <ul className="ai-breakdown-list">
        {suggestions.map((s) => (
          <li key={s.key} className="ai-breakdown-row">
            <input
              type="checkbox"
              checked={s.include}
              aria-label={t('ai.breakdown.include')}
              onChange={(e) => update(s.key, { include: e.target.checked })}
            />
            <input
              type="text"
              className="ai-breakdown-title"
              value={s.title}
              maxLength={TASK_TITLE_MAX_LENGTH}
              aria-label={t('ai.breakdown.subtaskTitle')}
              onChange={(e) => update(s.key, { title: e.target.value })}
            />
            <input
              type="number"
              className="ai-breakdown-pomodoros"
              min={1}
              max={8}
              value={s.pomodoros || ''}
              aria-label={t('ai.breakdown.pomodoros')}
              // Empty while retyping (0); back to at least 1 on leaving the field.
              onChange={(e) =>
                update(s.key, { pomodoros: Math.min(8, Math.max(0, Math.trunc(Number(e.target.value)) || 0)) })
              }
              onBlur={() => update(s.key, { pomodoros: Math.max(1, s.pomodoros) })}
            />
          </li>
        ))}
      </ul>
      {chosen.length > 0 && (
        <label className="ai-breakdown-estimate">
          <input type="checkbox" checked={setEstimate} onChange={(e) => setSetEstimate(e.target.checked)} />
          {t('ai.breakdown.setEstimate', { count: Math.min(99, total) })}
        </label>
      )}
      <div className="ai-breakdown-actions">
        <Button type="button" variant="ghost" onClick={() => setState({ phase: 'idle' })}>
          {t('ai.breakdown.discard')}
        </Button>
        <Button type="button" variant="ghost" onClick={() => void ask()}>
          {t('ai.breakdown.again')}
        </Button>
        <Button
          type="button"
          variant="primary"
          disabled={chosen.length === 0}
          onClick={() => {
            onAccept({
              titles: chosen.map((s) => s.title.trim()),
              estimate: setEstimate ? Math.min(99, Math.max(1, total)) : null
            })
            setState({ phase: 'idle' })
            setSetEstimate(false)
          }}
        >
          {t('ai.breakdown.add', { count: chosen.length })}
        </Button>
      </div>
    </section>
  )
}

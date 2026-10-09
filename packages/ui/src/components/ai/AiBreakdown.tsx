import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AI_BREAKDOWN_MAX_SUBTASKS } from '@ekagram/contract/constants'
import type { AiFailure } from '@ekagram/contract/ai-stream'
import { useAiAccess, useAiRun } from '../../hooks/useAiRun'
import { Button } from '../shared/Button'
import { chosenSuggestions, readSuggestions, SuggestionList, type Suggestion } from './Suggestions'
import './ai.css'

// Task breakdown (#148), in the task form: AI suggests subtasks with estimates, the person edits and
// picks them, and only what they accept is added (as ordinary subtasks, saved and synced with the task).

export interface AcceptedBreakdown {
  titles: string[]
  /** The task's new estimate, if the person chose to take the suggested one. */
  estimate: number | null
}

/** The suggestions in an answer (checked by the API; read defensively all the same). */
export const suggestionsOf = (value: unknown) =>
  readSuggestions((value as { subtasks?: unknown } | null)?.subtasks, AI_BREAKDOWN_MAX_SUBTASKS)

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
  const { available, offline } = useAiAccess()
  const { run, stop } = useAiRun()
  const [state, setState] = useState<State>({ phase: 'idle' })
  const [setEstimate, setSetEstimate] = useState(false)

  if (!available) return null

  const ask = async () => {
    const result = await run(
      'breakdown',
      { title: title.trim(), notes: notes.trim() || undefined, existing: existing.length ? existing : undefined },
      { onStart: () => setState({ phase: 'asking' }) }
    )
    // Nothing sent: as it was.
    if (!result) return
    if (!result.ok) {
      setState(result.reason === 'cancelled' ? { phase: 'idle' } : { phase: 'failed', reason: result.reason })
      return
    }
    const suggestions = suggestionsOf(result.value)
    setState(suggestions ? { phase: 'preview', suggestions } : { phase: 'failed', reason: 'ai_invalid_output' })
  }

  if (state.phase === 'idle' || state.phase === 'asking') {
    const asking = state.phase === 'asking'
    return (
      <div className="ai-breakdown-bar">
        <Button
          type="button"
          variant="ghost"
          className="ai-breakdown-ask"
          disabled={asking || !title.trim() || offline}
          title={offline ? t('ai.offline') : undefined}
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
  const chosen = chosenSuggestions(suggestions, room)
  const total = chosen.reduce((sum, s) => sum + s.pomodoros, 0)

  return (
    <section className="ai-breakdown" aria-label={t('ai.breakdown.title')}>
      <p className="ai-breakdown-hint">{t('ai.breakdown.hint')}</p>
      <SuggestionList
        suggestions={suggestions}
        onChange={(next) => setState({ phase: 'preview', suggestions: next })}
      />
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
              titles: chosen.map((s) => s.title),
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

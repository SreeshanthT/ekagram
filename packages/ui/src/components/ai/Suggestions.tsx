import { useTranslation } from 'react-i18next'
import { TASK_TITLE_MAX_LENGTH } from '@ekagram/contract/constants'

// Suggested tasks or subtasks from AI (#148, #149), shown to edit before anything is added: each can be
// unticked, renamed and re-estimated.

export interface Suggestion {
  key: number
  title: string
  /** Focus sessions; 0 while the field is being retyped. */
  pomodoros: number
  include: boolean
}

/** The suggestions in an answer's list (checked by the API; read defensively all the same). */
export function readSuggestions(list: unknown, max: number): Suggestion[] | null {
  if (!Array.isArray(list)) return null
  const suggestions = list
    .slice(0, max)
    .filter((s): s is { title: string; pomodoros: number } => typeof s?.title === 'string' && s.title.trim() !== '')
    .map((s, key) => ({
      key,
      title: s.title.trim().slice(0, TASK_TITLE_MAX_LENGTH),
      pomodoros: Number.isInteger(s.pomodoros) ? Math.min(8, Math.max(1, s.pomodoros)) : 1,
      include: true
    }))
  return suggestions.length > 0 ? suggestions : null
}

/** The ones to add: ticked, with a title, at most `room`. */
export const chosenSuggestions = (suggestions: Suggestion[], room = Infinity) =>
  suggestions
    .filter((s) => s.include && s.title.trim())
    .slice(0, Math.max(0, room))
    .map((s) => ({ title: s.title.trim(), pomodoros: Math.max(1, s.pomodoros) }))

export function SuggestionList({
  suggestions,
  onChange
}: {
  suggestions: Suggestion[]
  onChange: (suggestions: Suggestion[]) => void
}) {
  const { t } = useTranslation()
  const update = (key: number, change: Partial<Suggestion>) =>
    onChange(suggestions.map((s) => (s.key === key ? { ...s, ...change } : s)))
  return (
    <ul className="ai-breakdown-list">
      {suggestions.map((s) => (
        <li key={s.key} className="ai-breakdown-row">
          <input
            type="checkbox"
            checked={s.include}
            aria-label={t('ai.suggestions.include')}
            onChange={(e) => update(s.key, { include: e.target.checked })}
          />
          <input
            type="text"
            className="ai-breakdown-title"
            value={s.title}
            maxLength={TASK_TITLE_MAX_LENGTH}
            aria-label={t('ai.suggestions.title')}
            onChange={(e) => update(s.key, { title: e.target.value })}
          />
          <input
            type="number"
            className="ai-breakdown-pomodoros"
            min={1}
            max={8}
            value={s.pomodoros || ''}
            aria-label={t('ai.suggestions.pomodoros')}
            // Empty while retyping (0); back to at least 1 on leaving the field.
            onChange={(e) =>
              update(s.key, { pomodoros: Math.min(8, Math.max(0, Math.trunc(Number(e.target.value)) || 0)) })
            }
            onBlur={() => update(s.key, { pomodoros: Math.max(1, s.pomodoros) })}
          />
        </li>
      ))}
    </ul>
  )
}

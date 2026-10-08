import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Task } from '@ekagram/contract'
import type { AiFailure } from '@ekagram/contract/ai-stream'
import {
  AI_NOTE_PROMPT_MAX_LENGTH,
  AI_NOTE_TASKS_MAX,
  AI_NOTE_TIDY_MAX_LENGTH,
  NOTE_BODY_MAX_LENGTH
} from '@ekagram/contract/constants'
import { todayIso } from '@ekagram/core'
import { useAiRun } from '../../hooks/useAiRun'
import { useTaskStore } from '../../state/taskStore'
import { Button } from '../shared/Button'
import { NoteMarkdown } from '../notes/NoteMarkdown'
import { chosenSuggestions, readSuggestions, SuggestionList, type Suggestion } from './Suggestions'
import './ai.css'

// The AI assistant in a note (#149): draft it from a prompt, summarize or tidy it, or find the tasks
// in it. Text answers render as they stream; nothing changes the note until the person applies it, and
// whatever was applied can be undone.

export type NoteTextAction = 'draft' | 'summarize' | 'tidy'

/** The note's body with an answer applied. */
export function applyToBody(action: NoteTextAction, body: string, answer: string, summaryHeading: string): string {
  const text = answer.trim()
  const current = body.trimEnd()
  let next: string
  if (action === 'tidy' || !current) next = text
  else if (action === 'summarize') next = `## ${summaryHeading}\n\n${text}\n\n${current}`
  else next = `${current}\n\n${text}`
  return next.slice(0, NOTE_BODY_MAX_LENGTH)
}

/** The tasks in a note's answer (checked by the API; read defensively all the same). */
export const noteTasksOf = (value: unknown) =>
  readSuggestions((value as { tasks?: unknown } | null)?.tasks, AI_NOTE_TASKS_MAX)

type State =
  | { phase: 'menu' }
  | { phase: 'prompt' }
  | { phase: 'writing'; action: NoteTextAction; text: string }
  | { phase: 'written'; action: NoteTextAction; text: string; stopped: boolean }
  | { phase: 'finding' }
  | { phase: 'tasks'; suggestions: Suggestion[] | null }
  | { phase: 'failed'; reason: AiFailure; retry: () => void }
  /** Applied to the note: undoable while the note still reads as it was left. */
  | { phase: 'applied'; before: string; after: string }
  | { phase: 'tasksAdded'; tasks: Task[] }

export function NoteAi({
  title,
  body,
  onBodyChange,
  onClose
}: {
  title: string
  body: string
  /** Changes the note's body (saved like typing). */
  onBodyChange: (body: string) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const { run, stop } = useAiRun()
  const addTasks = useTaskStore((s) => s.addTasks)
  const removeTask = useTaskStore((s) => s.removeTask)
  const purgeTask = useTaskStore((s) => s.purgeTask)
  const [state, setState] = useState<State>({ phase: 'menu' })
  const [prompt, setPrompt] = useState('')

  const hasBody = body.trim() !== ''
  const noteTitle = title.trim() || undefined

  const write = async (action: NoteTextAction) => {
    const again = () => void write(action)
    let text = ''
    setState({ phase: 'writing', action, text })
    const input =
      action === 'draft' ? { prompt: prompt.trim(), title: noteTitle } : { action, title: noteTitle, body: body.trim() }
    const result = await run(action === 'draft' ? 'note_draft' : 'note_rewrite', input, (delta) => {
      text += delta
      setState({ phase: 'writing', action, text })
    })
    if (!result) return setState(action === 'draft' ? { phase: 'prompt' } : { phase: 'menu' })
    if (result.ok) return setState({ phase: 'written', action, text: result.text, stopped: false })
    // Stopped part-way: what came so far can still be used, or discarded.
    if (result.reason === 'cancelled' && result.partial.trim())
      return setState({ phase: 'written', action, text: result.partial, stopped: true })
    if (result.reason === 'cancelled') return setState({ phase: 'menu' })
    setState({ phase: 'failed', reason: result.reason, retry: again })
  }

  const findTasks = async () => {
    setState({ phase: 'finding' })
    const result = await run('note_tasks', { title: noteTitle, body: body.trim() })
    if (!result || (!result.ok && result.reason === 'cancelled')) return setState({ phase: 'menu' })
    if (!result.ok) return setState({ phase: 'failed', reason: result.reason, retry: () => void findTasks() })
    setState({ phase: 'tasks', suggestions: noteTasksOf(result.value) })
  }

  const apply = (action: NoteTextAction, text: string) => {
    const after = applyToBody(action, body, text, t('ai.notes.summaryHeading'))
    setState({ phase: 'applied', before: body, after })
    onBodyChange(after)
  }

  const content = (() => {
    switch (state.phase) {
      case 'menu':
        return (
          <div className="ai-note-actions">
            <Button type="button" variant="ghost" onClick={() => setState({ phase: 'prompt' })}>
              {t('ai.notes.draft')}
            </Button>
            <Button type="button" variant="ghost" disabled={!hasBody} onClick={() => void write('summarize')}>
              {t('ai.notes.summarize')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={!hasBody || body.trim().length > AI_NOTE_TIDY_MAX_LENGTH}
              title={
                body.trim().length > AI_NOTE_TIDY_MAX_LENGTH
                  ? t('ai.notes.tooLongToTidy', { count: AI_NOTE_TIDY_MAX_LENGTH })
                  : undefined
              }
              onClick={() => void write('tidy')}
            >
              {t('ai.notes.tidy')}
            </Button>
            <Button type="button" variant="ghost" disabled={!hasBody} onClick={() => void findTasks()}>
              {t('ai.notes.tasks')}
            </Button>
          </div>
        )
      case 'prompt':
        return (
          <form
            className="ai-note-prompt"
            onSubmit={(e) => {
              e.preventDefault()
              if (prompt.trim()) void write('draft')
            }}
          >
            <label className="ai-note-label" htmlFor="ai-note-prompt">
              {t('ai.notes.promptLabel')}
            </label>
            <textarea
              id="ai-note-prompt"
              className="ai-note-prompt-text"
              value={prompt}
              rows={2}
              autoFocus
              maxLength={AI_NOTE_PROMPT_MAX_LENGTH}
              placeholder={t('ai.notes.promptPlaceholder')}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  if (prompt.trim()) void write('draft')
                }
              }}
            />
            <div className="ai-note-actions">
              <Button type="button" variant="ghost" onClick={() => setState({ phase: 'menu' })}>
                {t('ai.notes.discard')}
              </Button>
              <Button type="submit" variant="primary" disabled={!prompt.trim()}>
                {t('ai.notes.write')}
              </Button>
            </div>
          </form>
        )
      case 'writing':
      case 'written': {
        const writing = state.phase === 'writing'
        return (
          <>
            <div className="ai-note-answer" aria-live="polite" aria-busy={writing}>
              {state.text.trim() ? (
                <NoteMarkdown source={state.text} />
              ) : (
                <p className="ai-note-muted">{t('ai.notes.writing')}</p>
              )}
            </div>
            {writing ? (
              <div className="ai-note-actions">
                <Button type="button" variant="ghost" onClick={stop}>
                  {t('ai.stop')}
                </Button>
              </div>
            ) : (
              <div className="ai-note-actions">
                {state.stopped && <span className="ai-note-muted">{t('ai.notes.stopped')}</span>}
                <Button type="button" variant="ghost" onClick={() => setState({ phase: 'menu' })}>
                  {t('ai.notes.discard')}
                </Button>
                <Button type="button" variant="ghost" onClick={() => void write(state.action)}>
                  {t('ai.notes.again')}
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  disabled={!state.text.trim()}
                  onClick={() => apply(state.action, state.text)}
                >
                  {state.action === 'tidy'
                    ? t('ai.notes.replace')
                    : state.action === 'summarize'
                      ? t('ai.notes.addSummary')
                      : t('ai.notes.insert')}
                </Button>
              </div>
            )}
          </>
        )
      }
      case 'finding':
        return (
          <div className="ai-note-actions">
            <span className="ai-note-muted">{t('ai.breakdown.asking')}</span>
            <Button type="button" variant="ghost" onClick={stop}>
              {t('ai.stop')}
            </Button>
          </div>
        )
      case 'tasks': {
        if (!state.suggestions) {
          return (
            <div className="ai-note-actions">
              <span className="ai-note-muted">{t('ai.notes.noTasks')}</span>
              <Button type="button" variant="ghost" onClick={() => setState({ phase: 'menu' })}>
                {t('ai.notes.discard')}
              </Button>
            </div>
          )
        }
        const chosen = chosenSuggestions(state.suggestions)
        return (
          <>
            <p className="ai-breakdown-hint">{t('ai.notes.tasksHint')}</p>
            <SuggestionList
              suggestions={state.suggestions}
              onChange={(suggestions) => setState({ phase: 'tasks', suggestions })}
            />
            <div className="ai-note-actions">
              <Button type="button" variant="ghost" onClick={() => setState({ phase: 'menu' })}>
                {t('ai.notes.discard')}
              </Button>
              <Button type="button" variant="ghost" onClick={() => void findTasks()}>
                {t('ai.notes.again')}
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={chosen.length === 0}
                onClick={async () => {
                  const dueDate = todayIso()
                  const tasks = await addTasks(
                    chosen.map((c) => ({ title: c.title, dueDate, estimatedPomodoros: c.pomodoros }))
                  )
                  setState(tasks.length > 0 ? { phase: 'tasksAdded', tasks } : { phase: 'menu' })
                }}
              >
                {t('ai.notes.addTasks', { count: chosen.length })}
              </Button>
            </div>
          </>
        )
      }
      case 'failed':
        return (
          <div className="ai-note-actions" role="alert">
            <span className="ai-breakdown-error">{t(`ai.errors.${state.reason}`)}</span>
            <Button type="button" variant="ghost" onClick={state.retry}>
              {t('ai.retry')}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setState({ phase: 'menu' })}>
              {t('ai.notes.discard')}
            </Button>
          </div>
        )
      case 'applied':
        return (
          <div className="ai-note-actions" role="status">
            <span className="ai-note-muted">{t('ai.notes.applied')}</span>
            {/* Undo only while the note is as the change left it: later typing isn't thrown away. */}
            {body === state.after && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  onBodyChange(state.before)
                  setState({ phase: 'menu' })
                }}
              >
                {t('ai.notes.undo')}
              </Button>
            )}
          </div>
        )
      case 'tasksAdded':
        return (
          <div className="ai-note-actions" role="status">
            <span className="ai-note-muted">{t('ai.notes.tasksAdded', { count: state.tasks.length })}</span>
            <Button
              type="button"
              variant="ghost"
              onClick={async () => {
                setState({ phase: 'menu' })
                for (const task of state.tasks) {
                  if (await removeTask(task.id)) await purgeTask(task.id)
                }
              }}
            >
              {t('ai.notes.undo')}
            </Button>
          </div>
        )
    }
  })()

  return (
    <section className="ai-note" aria-label={t('ai.notes.openLabel')}>
      <div className="ai-note-body">{content}</div>
      <button
        type="button"
        className="icon-btn ai-note-close"
        aria-label={t('ai.notes.close')}
        title={t('ai.notes.close')}
        onClick={() => {
          stop()
          onClose()
        }}
      >
        ×
      </button>
    </section>
  )
}

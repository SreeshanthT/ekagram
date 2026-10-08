import { useEffect, useRef, useState } from 'react'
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
import { AskPanel } from './AskPanel'
import { chosenSuggestions, readSuggestions, SuggestionList, type Suggestion } from './Suggestions'
import './ai.css'

// The AI assistant in a note (#149): draft it from a prompt, summarize or tidy it, or find the tasks
// in it. Text answers render as they stream; nothing changes the note until the person applies it, and
// whatever was applied can be undone.

export type NoteTextAction = 'draft' | 'summarize' | 'tidy'

/** How often a streaming answer is re-rendered (each render parses all of it as Markdown). */
const STREAM_RENDER_MS = 100

/** The note's body with an answer applied, or null if that would make the note too long (nothing of
 *  the note is ever cut to make room). */
export function applyToBody(
  action: NoteTextAction,
  body: string,
  answer: string,
  summaryHeading: string
): string | null {
  const text = answer.trim()
  const current = body.trimEnd()
  let next: string
  if (action === 'tidy' || !current) next = text
  else if (action === 'summarize') next = `## ${summaryHeading}\n\n${text}\n\n${current}`
  else next = `${current}\n\n${text}`
  return next.length <= NOTE_BODY_MAX_LENGTH ? next : null
}

/** The tasks in a note's answer (checked by the API; read defensively all the same). */
export const noteTasksOf = (value: unknown) =>
  readSuggestions((value as { tasks?: unknown } | null)?.tasks, AI_NOTE_TASKS_MAX)

interface Written {
  action: NoteTextAction
  text: string
  /** The body the answer was written from (a tidy replaces exactly that). */
  source: string
  /** Stopped by the person, or cut short at the answer's length limit: unfinished. */
  stopped: boolean
  cutShort: boolean
}

type State =
  | { phase: 'menu' }
  | { phase: 'prompt' }
  | { phase: 'writing'; action: NoteTextAction; text: string }
  | ({ phase: 'written' } & Written)
  | { phase: 'finding' }
  | { phase: 'tasks'; suggestions: Suggestion[] | null }
  | { phase: 'adding' }
  | { phase: 'failed'; reason: AiFailure; retry: () => void }
  /** Applied to the note: undoable while the note still reads as it was left. */
  | { phase: 'applied'; before: string; after: string }
  | { phase: 'tasksAdded'; tasks: Task[] }
  | { phase: 'ask' }

export function NoteAi({
  noteId,
  title,
  body,
  onBodyChange,
  onClose
}: {
  noteId: string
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
  const renderTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => clearTimeout(renderTimer.current), [])

  const hasBody = body.trim() !== ''
  const noteTitle = title.trim() || undefined

  const write = async (action: NoteTextAction) => {
    const source = body
    let text = ''
    const show = () => {
      renderTimer.current = undefined
      setState({ phase: 'writing', action, text })
    }
    const input =
      action === 'draft' ? { prompt: prompt.trim(), title: noteTitle } : { action, title: noteTitle, body: body.trim() }
    const result = await run(action === 'draft' ? 'note_draft' : 'note_rewrite', input, {
      onStart: show,
      onDelta: (delta) => {
        text += delta
        // At most a few renders a second, however finely it streams.
        renderTimer.current ??= setTimeout(show, STREAM_RENDER_MS)
      }
    })
    clearTimeout(renderTimer.current)
    renderTimer.current = undefined
    if (!result) return
    const written = { action, source, stopped: false, cutShort: false }
    if (result.ok)
      return setState({ phase: 'written', ...written, text: result.text, cutShort: !!result.done.cutShort })
    // Stopped part-way: what came so far can still be used, or discarded.
    if (result.reason === 'cancelled' && result.partial.trim())
      return setState({ phase: 'written', ...written, text: result.partial, stopped: true })
    if (result.reason === 'cancelled') return setState({ phase: action === 'draft' ? 'prompt' : 'menu' })
    setState({ phase: 'failed', reason: result.reason, retry: () => void write(action) })
  }

  const findTasks = async () => {
    const result = await run(
      'note_tasks',
      { title: noteTitle, body: body.trim() },
      { onStart: () => setState({ phase: 'finding' }) }
    )
    if (!result) return
    if (!result.ok && result.reason === 'cancelled') return setState({ phase: 'menu' })
    if (!result.ok) return setState({ phase: 'failed', reason: result.reason, retry: () => void findTasks() })
    setState({ phase: 'tasks', suggestions: noteTasksOf(result.value) })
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
            <Button type="button" variant="ghost" onClick={() => setState({ phase: 'ask' })}>
              {t('ai.ask.openNote')}
            </Button>
          </div>
        )
      case 'ask':
        return (
          <AskPanel
            subject={{ kind: 'note', id: noteId }}
            title={title}
            body={body}
            onClose={() => setState({ phase: 'menu' })}
          />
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
        return (
          <>
            <div className="ai-note-answer" aria-live="polite" aria-busy="true">
              {state.text.trim() ? (
                <NoteMarkdown source={state.text} />
              ) : (
                <p className="ai-note-muted">{t('ai.notes.writing')}</p>
              )}
            </div>
            <div className="ai-note-actions">
              <Button type="button" variant="ghost" onClick={stop}>
                {t('ai.stop')}
              </Button>
            </div>
          </>
        )
      case 'written': {
        const { action, text, source } = state
        const unfinished = state.stopped || state.cutShort
        // A tidy replaces the whole note: only with a whole answer, for the note as it was sent.
        const blocker =
          action === 'tidy' && unfinished
            ? t('ai.notes.cutShortTidy')
            : action === 'tidy' && body !== source
              ? t('ai.notes.changedSince')
              : null
        const next = blocker ? null : applyToBody(action, body, text, t('ai.notes.summaryHeading'))
        const note = blocker ?? (next === null ? t('ai.notes.tooLong') : null)
        return (
          <>
            <div className="ai-note-answer">
              <NoteMarkdown source={text} />
            </div>
            <div className="ai-note-actions">
              {(note || unfinished) && (
                <span className="ai-note-muted" role="status">
                  {note ?? (state.stopped ? t('ai.notes.stopped') : t('ai.notes.cutShort'))}
                </span>
              )}
              <Button type="button" variant="ghost" onClick={() => setState({ phase: 'menu' })}>
                {t('ai.notes.discard')}
              </Button>
              <Button type="button" variant="ghost" onClick={() => void write(action)}>
                {t('ai.notes.again')}
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={next === null || !text.trim()}
                onClick={() => {
                  if (next === null) return
                  setState({ phase: 'applied', before: body, after: next })
                  onBodyChange(next)
                }}
              >
                {action === 'tidy'
                  ? t('ai.notes.replace')
                  : action === 'summarize'
                    ? t('ai.notes.addSummary')
                    : t('ai.notes.insert')}
              </Button>
            </div>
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
                {t('ai.notes.done')}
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
                  // Leaving this phase first: a second click can't add them twice.
                  setState({ phase: 'adding' })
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
      case 'adding':
        return (
          <div className="ai-note-actions">
            <span className="ai-note-muted">{t('ai.notes.adding')}</span>
          </div>
        )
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
            <Button type="button" variant="ghost" onClick={() => setState({ phase: 'menu' })}>
              {t('ai.notes.done')}
            </Button>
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
            <Button type="button" variant="ghost" onClick={() => setState({ phase: 'menu' })}>
              {t('ai.notes.done')}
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

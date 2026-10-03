import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Note, NoteUpdate, Task } from '@ekagram/contract'
import { NOTE_BODY_MAX_LENGTH, NOTE_TITLE_MAX_LENGTH } from '@ekagram/contract/constants'
import { Select } from '../shared/Select'
import { PinIcon, TrashIcon } from '../shared/icons'
import { useNoteStore } from '../../state/noteStore'
import { NoteMarkdown } from './NoteMarkdown'
import { linkedTask, tasksById } from './noteList'

export type EditorMode = 'edit' | 'split' | 'preview'
const MODES: EditorMode[] = ['edit', 'split', 'preview']

/** Typing is saved this long after the last keystroke (and at once when leaving the note). */
const SAVE_DELAY_MS = 500

interface NoteEditorProps {
  note: Note
  tasks: Task[]
  mode: EditorMode
  onModeChange: (mode: EditorMode) => void
  onDelete: () => void
  /** Put the cursor in the title (a note just created). */
  autoFocus?: boolean
}

export function NoteEditor({ note, tasks, mode, onModeChange, onDelete, autoFocus }: NoteEditorProps) {
  const { t } = useTranslation()
  const updateNote = useNoteStore((s) => s.updateNote)
  const [title, setTitle] = useState(note.title)
  const [body, setBody] = useState(note.body)
  const draft = useRef({ title: note.title, body: note.body })
  const pending = useRef<NoteUpdate>({})
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const flush = useCallback(() => {
    clearTimeout(timer.current)
    const updates = pending.current
    pending.current = {}
    if (Object.keys(updates).length > 0) void updateNote(note.id, updates)
  }, [note.id, updateNote])

  // Leaving the note (or the screen) saves what was typed.
  useEffect(() => flush, [flush])

  // A change from elsewhere (another window or device) shows here, unless it's this editor's own
  // typing still on its way, or the same text (the saved title is trimmed).
  useEffect(() => {
    if (!('title' in pending.current) && note.title !== draft.current.title.trim()) {
      draft.current.title = note.title
      setTitle(note.title)
    }
    if (!('body' in pending.current) && note.body !== draft.current.body) {
      draft.current.body = note.body
      setBody(note.body)
    }
  }, [note.title, note.body])

  const edit = (updates: NoteUpdate) => {
    Object.assign(pending.current, updates)
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, SAVE_DELAY_MS)
  }

  /** A change saved at once (pin, task link), after any typing waiting to be saved. */
  const change = (updates: NoteUpdate) => {
    flush()
    void updateNote(note.id, updates)
  }

  const task = linkedTask(note, tasksById(tasks))
  const taskOptions = [
    { value: '', label: t('notes.editor.noTask') },
    ...tasks.filter((x) => !x.completed || x.id === task?.id).map((x) => ({ value: x.id, label: x.title }))
  ]

  return (
    <section className="note-editor" aria-label={t('notes.editor.label')}>
      <div className="note-editor-toolbar">
        <div className="note-editor-modes" role="group" aria-label={t('notes.editor.modeLabel')}>
          {MODES.map((m) => (
            <button
              key={m}
              type="button"
              className={`note-editor-mode${mode === m ? ' active' : ''}`}
              aria-pressed={mode === m}
              onClick={() => onModeChange(m)}
            >
              {t(`notes.editor.mode.${m}`)}
            </button>
          ))}
        </div>
        <div className="note-editor-actions">
          <div className="note-editor-task" title={t('notes.editor.taskLabel')}>
            <span className="note-editor-task-label">{t('notes.editor.taskLabel')}</span>
            <Select value={task?.id ?? ''} options={taskOptions} onChange={(id) => change({ taskId: id || null })} />
          </div>
          <button
            type="button"
            className={`icon-btn note-editor-pin${note.pinned ? ' active' : ''}`}
            aria-pressed={note.pinned}
            aria-label={t('notes.editor.pin')}
            title={t('notes.editor.pin')}
            onClick={() => change({ pinned: !note.pinned })}
          >
            <PinIcon />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('notes.editor.delete')}
            title={t('notes.editor.delete')}
            onClick={() => {
              flush()
              onDelete()
            }}
          >
            <TrashIcon />
          </button>
        </div>
      </div>

      <input
        className="note-editor-title"
        value={title}
        maxLength={NOTE_TITLE_MAX_LENGTH}
        placeholder={t('notes.editor.titlePlaceholder')}
        aria-label={t('notes.editor.titleLabel')}
        autoFocus={autoFocus}
        onChange={(e) => {
          draft.current.title = e.target.value
          setTitle(e.target.value)
          edit({ title: e.target.value })
        }}
        onBlur={flush}
      />

      <div className={`note-editor-body mode-${mode}`}>
        {mode !== 'preview' && (
          <textarea
            className="note-editor-text"
            value={body}
            maxLength={NOTE_BODY_MAX_LENGTH}
            placeholder={t('notes.editor.bodyPlaceholder')}
            aria-label={t('notes.editor.bodyLabel')}
            onChange={(e) => {
              draft.current.body = e.target.value
              setBody(e.target.value)
              edit({ body: e.target.value })
            }}
            onBlur={flush}
          />
        )}
        {mode !== 'edit' && (
          <div className="note-editor-preview" role="region" aria-label={t('notes.editor.previewLabel')} tabIndex={0}>
            {body.trim() ? (
              <NoteMarkdown source={body} />
            ) : (
              <p className="note-empty">{t('notes.editor.emptyPreview')}</p>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

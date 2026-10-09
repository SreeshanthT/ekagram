import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Note, Task } from '@ekagram/contract'
import { NOTE_BODY_MAX_LENGTH, NOTE_TITLE_MAX_LENGTH } from '@ekagram/contract/constants'
import { Select } from '../shared/Select'
import { PinIcon, TrashIcon } from '../shared/icons'
import { useAiAccess } from '../../hooks/useAiRun'
import { useNoteDraft } from '../../hooks/useNoteDraft'
import { useAssistantContext } from '../../state/assistantContextStore'
import { NoteAi } from '../ai/NoteAi'
import { NoteMarkdown } from './NoteMarkdown'
import { linkedTask, tasksById } from './noteList'

export type EditorMode = 'edit' | 'split' | 'preview'
const MODES: EditorMode[] = ['edit', 'split', 'preview']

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
  const { title, body, setTitle, setBody, flush, change } = useNoteDraft(note)
  const ai = useAiAccess()
  // The assistant's "this note" (#230).
  useEffect(() => {
    useAssistantContext.getState().setOpenNote(note.id, flush)
    return () => {
      if (useAssistantContext.getState().openNoteId === note.id) useAssistantContext.getState().setOpenNote(null)
    }
  }, [note.id, flush])
  const [aiOpen, setAiOpen] = useState(false)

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
          {ai.available && (
            <button
              type="button"
              className={`note-editor-ai${aiOpen ? ' active' : ''}`}
              aria-pressed={aiOpen}
              aria-label={t('ai.notes.openLabel')}
              title={ai.offline && !aiOpen ? t('ai.offline') : t('ai.notes.openLabel')}
              disabled={ai.offline && !aiOpen}
              onClick={() => setAiOpen((open) => !open)}
            >
              {t('ai.notes.open')}
            </button>
          )}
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

      {ai.available && aiOpen && (
        <NoteAi
          noteId={note.id}
          title={title}
          body={body}
          onBodyChange={(next) => {
            setBody(next)
            flush()
          }}
          onClose={() => setAiOpen(false)}
        />
      )}

      <input
        className="note-editor-title"
        value={title}
        maxLength={NOTE_TITLE_MAX_LENGTH}
        placeholder={t('notes.editor.titlePlaceholder')}
        aria-label={t('notes.editor.titleLabel')}
        autoFocus={autoFocus}
        onChange={(e) => setTitle(e.target.value)}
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
            onChange={(e) => setBody(e.target.value)}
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

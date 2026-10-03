import { useId, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { todayIso } from '@ekagram/core'
import { platform } from '../../platform'
import { useNoteStore } from '../../state/noteStore'
import { useTaskStore } from '../../state/taskStore'
import { useModalDialog } from '../../hooks/useModalDialog'
import { captured, type CaptureKind } from './capture'
import './quickCapture.css'

const KINDS: CaptureKind[] = ['note', 'task']

interface QuickCaptureProps {
  /** Which kind is chosen at first (the setting). */
  defaultKind: CaptureKind
  /** Saved or dismissed. */
  onDone: (saved: boolean) => void
}

/**
 * Quick capture (#139): a box to put down a thought in a couple of seconds, as a note or a task.
 * Enter saves, Shift+Enter starts a new line, Escape closes; Alt+N and Alt+T switch the kind.
 */
export function QuickCapture({ defaultKind, onDone }: QuickCaptureProps) {
  const { t } = useTranslation()
  const [kind, setKind] = useState<CaptureKind>(defaultKind)
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const hintId = useId()

  const save = async () => {
    const result = captured(kind, text, todayIso())
    if (result === null) return
    if (result === 'tooLong') {
      setProblem(t(kind === 'task' ? 'capture.tooLongForTask' : 'capture.tooLong'))
      return
    }
    setSaving(true)
    setProblem(null)
    try {
      if (result.kind === 'note') {
        const note = await platform.notes.create(result.input)
        useNoteStore.setState((s) => (s.loaded ? { notes: [...s.notes, note] } : s))
      } else {
        const task = await platform.tasks.create(result.input)
        useTaskStore.setState((s) => (s.loaded ? { tasks: [...s.tasks, task] } : s))
      }
      onDone(true)
    } catch (err) {
      console.error('Quick capture failed', err)
      setProblem(t('capture.failed'))
      setSaving(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onDone(false)
    } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void save()
    } else if (e.altKey && !e.ctrlKey && !e.metaKey && (e.code === 'KeyN' || e.code === 'KeyT')) {
      e.preventDefault()
      setKind(e.code === 'KeyN' ? 'note' : 'task')
    }
  }

  return (
    <div className="quick-capture" onKeyDown={onKeyDown}>
      <div className="quick-capture-kinds" role="radiogroup" aria-label={t('capture.kindLabel')}>
        {KINDS.map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={kind === k}
            className={`quick-capture-kind${kind === k ? ' active' : ''}`}
            onClick={() => setKind(k)}
          >
            {t(`capture.kind.${k}`)}
          </button>
        ))}
      </div>
      <textarea
        className="quick-capture-text"
        value={text}
        rows={3}
        autoFocus
        placeholder={t(kind === 'note' ? 'capture.notePlaceholder' : 'capture.taskPlaceholder')}
        aria-label={t('capture.textLabel')}
        aria-describedby={hintId}
        disabled={saving}
        onChange={(e) => {
          setText(e.target.value)
          setProblem(null)
        }}
      />
      {problem && (
        <p className="quick-capture-problem" role="alert">
          {problem}
        </p>
      )}
      <div className="quick-capture-footer">
        <span id={hintId} className="quick-capture-hint">
          {t('capture.hint')}
        </span>
        <button type="button" className="btn btn-primary" disabled={saving || !text.trim()} onClick={() => void save()}>
          {t(kind === 'note' ? 'capture.saveNote' : 'capture.saveTask')}
        </button>
      </div>
    </div>
  )
}

/** Quick capture over the app, for the in-app shortcut and the rail button. */
export function QuickCaptureDialog({ defaultKind, onClose }: { defaultKind: CaptureKind; onClose: () => void }) {
  const { t } = useTranslation()
  const panelRef = useModalDialog<HTMLDivElement>(onClose)
  return (
    <div className="quick-capture-overlay" onClick={onClose}>
      <div
        ref={panelRef}
        className="quick-capture-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('capture.title')}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <QuickCapture defaultKind={defaultKind} onDone={onClose} />
      </div>
    </div>
  )
}

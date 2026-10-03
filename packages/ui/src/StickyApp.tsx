import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { NOTE_BODY_MAX_LENGTH } from '@ekagram/contract/constants'
import type { Note } from '@ekagram/contract'
import { platform } from './platform'
import { useNoteDraft } from './hooks/useNoteDraft'
import { useNoteStore } from './state/noteStore'
import { CloseIcon } from './components/shared/icons'
import { DEFAULT_STICKY_COLOR, stickyColor } from './components/notes/stickyRules'
import './styles/sticky.css'

/**
 * One sticky note in its own always-on-top window (#138, desktop). It follows changes from the main
 * window and other devices, reading only its own note, and closes itself if the note is deleted. The
 * bar (to move the window) and the close button are always there, even before the note has loaded or
 * if it can't be.
 */
export function StickyApp() {
  const { t } = useTranslation()
  // The note this window floats: `?id=` in its address.
  const [noteId] = useState(() => new URLSearchParams(window.location.search).get('id') ?? '')
  const notes = useNoteStore((s) => s.notes)
  const loaded = useNoteStore((s) => s.loaded)
  const loadFailed = useNoteStore((s) => s.loadFailed)
  const note = notes.find((n) => n.id === noteId && n.kind === 'sticky')

  useEffect(() => {
    const reload = () => void useNoteStore.getState().loadOne(noteId)
    reload()
    const offNotes = platform.notes.onChanged(reload)
    const offData = platform.data.onChanged(reload)
    return () => {
      offNotes()
      offData()
    }
  }, [noteId])

  useEffect(() => {
    if (loaded && !note) window.close()
  }, [loaded, note])

  if (note) return <FloatingSticky note={note} />
  return (
    <StickyFrame color={DEFAULT_STICKY_COLOR}>
      {loadFailed && (
        <div className="floating-sticky-problem" role="alert">
          <p>{t('notes.sticky.loadFailed')}</p>
          <button type="button" onClick={() => void useNoteStore.getState().loadOne(noteId)}>
            {t('notes.retry')}
          </button>
        </div>
      )}
    </StickyFrame>
  )
}

/** The window's color, its bar (which moves the window) and its close button. */
function StickyFrame({ color, onClose, children }: { color: string; onClose?: () => void; children: ReactNode }) {
  const { t } = useTranslation()
  return (
    <div className="floating-sticky" style={{ background: color }}>
      <div className="floating-sticky-bar">
        <button
          type="button"
          className="floating-sticky-close"
          aria-label={t('notes.sticky.close')}
          title={t('notes.sticky.close')}
          onClick={() => {
            onClose?.()
            window.close()
          }}
        >
          <CloseIcon />
        </button>
      </div>
      {children}
    </div>
  )
}

function FloatingSticky({ note }: { note: Note }) {
  const { t } = useTranslation()
  const { body, setBody, flush } = useNoteDraft(note)

  // Closing the window saves what was typed first.
  useEffect(() => {
    window.addEventListener('beforeunload', flush)
    return () => window.removeEventListener('beforeunload', flush)
  }, [flush])

  return (
    <StickyFrame color={stickyColor(note)} onClose={flush}>
      <textarea
        className="floating-sticky-text"
        value={body}
        maxLength={NOTE_BODY_MAX_LENGTH}
        aria-label={t('notes.sticky.textLabel')}
        autoFocus
        onChange={(e) => setBody(e.target.value)}
        onBlur={flush}
      />
    </StickyFrame>
  )
}

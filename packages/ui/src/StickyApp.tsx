import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { NOTE_BODY_MAX_LENGTH } from '@ekagram/contract/constants'
import type { Note } from '@ekagram/contract'
import { platform } from './platform'
import { useNoteDraft } from './hooks/useNoteDraft'
import { useNoteStore } from './state/noteStore'
import { CloseIcon } from './components/shared/icons'
import { stickyColor } from './components/notes/stickyRules'
import './styles/sticky.css'

/**
 * One sticky note in its own always-on-top window (#138, desktop). It follows changes from the main
 * window and other devices, and closes itself if the note is deleted.
 */
export function StickyApp() {
  const { t } = useTranslation()
  // The note this window floats: `?id=` in its address.
  const [noteId] = useState(() => new URLSearchParams(window.location.search).get('id'))
  const notes = useNoteStore((s) => s.notes)
  const loaded = useNoteStore((s) => s.loaded)
  const note = notes.find((n) => n.id === noteId && n.kind === 'sticky')

  useEffect(() => {
    const reload = () => void useNoteStore.getState().load()
    reload()
    const offNotes = platform.notes.onChanged(reload)
    const offData = platform.data.onChanged(reload)
    return () => {
      offNotes()
      offData()
    }
  }, [])

  useEffect(() => {
    if (loaded && !note) window.close()
  }, [loaded, note])

  if (!note) return null
  return <FloatingSticky note={note} closeLabel={t('notes.sticky.close')} textLabel={t('notes.sticky.textLabel')} />
}

function FloatingSticky({ note, closeLabel, textLabel }: { note: Note; closeLabel: string; textLabel: string }) {
  const { body, setBody, flush } = useNoteDraft(note)

  // Closing the window saves what was typed first.
  useEffect(() => {
    window.addEventListener('beforeunload', flush)
    return () => window.removeEventListener('beforeunload', flush)
  }, [flush])

  return (
    <div className="floating-sticky" style={{ background: stickyColor(note) }}>
      <div className="floating-sticky-bar">
        <button
          type="button"
          className="floating-sticky-close"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={() => {
            flush()
            window.close()
          }}
        >
          <CloseIcon />
        </button>
      </div>
      <textarea
        className="floating-sticky-text"
        value={body}
        maxLength={NOTE_BODY_MAX_LENGTH}
        aria-label={textLabel}
        autoFocus
        onChange={(e) => setBody(e.target.value)}
        onBlur={flush}
      />
    </div>
  )
}

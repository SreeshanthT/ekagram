import { useCallback, useEffect, useRef, useState } from 'react'
import type { Note, NoteUpdate } from '@ekagram/contract'
import { useNoteStore } from '../state/noteStore'

/** Typing is saved this long after the last keystroke (and at once when leaving the note). */
const SAVE_DELAY_MS = 500

/**
 * A note's title and body as being typed, saved shortly after typing stops and when the note is left
 * (#137, shared by the notes editor, the sticky board and floating sticky notes). A change from
 * elsewhere (another window or device) shows, unless it's this draft's own typing still on its way,
 * or the same text (a saved title is trimmed).
 */
export function useNoteDraft(note: Note) {
  const updateNote = useNoteStore((s) => s.updateNote)
  const [title, setTitleState] = useState(note.title)
  const [body, setBodyState] = useState(note.body)
  const draft = useRef({ title: note.title, body: note.body })
  const pending = useRef<NoteUpdate>({})
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const flush = useCallback(() => {
    clearTimeout(timer.current)
    const updates = pending.current
    pending.current = {}
    if (Object.keys(updates).length > 0) void updateNote(note.id, updates)
  }, [note.id, updateNote])

  // Leaving the note saves what was typed.
  useEffect(() => flush, [flush])

  useEffect(() => {
    if (!('title' in pending.current) && note.title !== draft.current.title.trim()) {
      draft.current.title = note.title
      setTitleState(note.title)
    }
    if (!('body' in pending.current) && note.body !== draft.current.body) {
      draft.current.body = note.body
      setBodyState(note.body)
    }
  }, [note.title, note.body])

  const edit = (updates: NoteUpdate) => {
    Object.assign(pending.current, updates)
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, SAVE_DELAY_MS)
  }

  return {
    title,
    body,
    setTitle(value: string) {
      draft.current.title = value
      setTitleState(value)
      edit({ title: value })
    },
    setBody(value: string) {
      draft.current.body = value
      setBodyState(value)
      edit({ body: value })
    },
    /** Saves typing still waiting. */
    flush,
    /** A change saved at once (pin, color, task link), after any typing waiting to be saved. */
    change(updates: NoteUpdate) {
      flush()
      void updateNote(note.id, updates)
    }
  }
}

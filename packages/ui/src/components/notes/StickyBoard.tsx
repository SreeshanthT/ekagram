import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { Note, Task } from '@ekagram/contract'
import { NOTE_BODY_MAX_LENGTH } from '@ekagram/contract/constants'
import { platform } from '../../platform'
import { useNoteDraft } from '../../hooks/useNoteDraft'
import { useNoteStore } from '../../state/noteStore'
import { DragHandleIcon, PaletteIcon, PopOutIcon, TrashIcon } from '../shared/icons'
import { visibleNotes } from './noteList'
import { STICKY_COLORS, boardNotes, dropIndex, planMove, stickyColor } from './stickyRules'

const COLOR_NAMES = ['yellow', 'orange', 'pink', 'purple', 'blue', 'green'] as const

interface StickyBoardProps {
  /** Every note; the board shows the sticky ones. */
  notes: Note[]
  tasks: Map<string, Task>
  /** Only the sticky notes matching this are shown (and then they can't be rearranged). */
  query: string
  onClearQuery: () => void
  /** Asks before deleting a note with something written in it. */
  onDelete: (id: string) => void
}

/** Sticky notes (#138): short colored notes arranged on a board, by dragging or with the keyboard. */
export function StickyBoard({ notes, tasks, query, onClearQuery, onDelete }: StickyBoardProps) {
  const { t } = useTranslation()
  const addNote = useNoteStore((s) => s.addNote)
  const updateNote = useNoteStore((s) => s.updateNote)
  const [createdId, setCreatedId] = useState<string | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  const [focusId, setFocusId] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const boardRef = useRef<HTMLDivElement>(null)

  const board = boardNotes(notes)
  // The same search as the other views (title, text, linked task), in the board's order.
  const matching = query.trim() ? new Set(visibleNotes(notes, tasks, 'sticky', query).map((n) => n.id)) : null
  const shown = matching ? board.filter((n) => matching.has(n.id)) : board
  const canArrange = !matching

  // A note moved with the keyboard keeps the focus on its handle.
  useEffect(() => {
    if (!focusId) return
    boardRef.current?.querySelector<HTMLElement>(`[data-handle="${CSS.escape(focusId)}"]`)?.focus()
    setFocusId(null)
  }, [focusId, notes])

  /** Puts note `id` at `index` (its place once moved), and says where it went. */
  const move = (id: string, index: number) => {
    const changes = planMove(board, id, index)
    if (!changes) return
    for (const { id: changed, order } of changes) void updateNote(changed, { order })
    const at = Math.max(0, Math.min(board.length - 1, index))
    setAnnouncement(t('notes.sticky.moved', { position: at + 1, count: board.length }))
  }

  const create = async () => {
    // A new, empty note wouldn't match a search: show the whole board.
    onClearQuery()
    const color = STICKY_COLORS[board.length % STICKY_COLORS.length]
    const note = await addNote({ kind: 'sticky', title: '', body: '', color })
    if (note) setCreatedId(note.id)
  }

  /** A drop anywhere on the board, gaps between cards included, lands where the pointer is. */
  const drop = (x: number, y: number) => {
    const id = dragId
    setDragId(null)
    if (!id || !boardRef.current) return
    const cards = [...boardRef.current.querySelectorAll<HTMLElement>('.sticky-card')]
    const at = dropIndex(
      cards.map((c) => c.getBoundingClientRect()),
      x,
      y
    )
    // `at` counts the moved note itself if it was before the drop point.
    const from = board.findIndex((n) => n.id === id)
    move(id, from !== -1 && from < at ? at - 1 : at)
  }

  return (
    <section className="sticky-board-pane" aria-label={t('notes.sticky.boardLabel')}>
      <div className="notes-header">
        <h1 className="screen-title">{t('notes.view.sticky')}</h1>
        <button type="button" className="btn btn-primary notes-new" onClick={() => void create()}>
          {t('notes.sticky.new')}
        </button>
      </div>
      {!canArrange && shown.length > 0 && <p className="note-empty">{t('notes.sticky.searchNoArrange')}</p>}
      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>
      {shown.length === 0 ? (
        <p className="note-empty">{t(matching ? 'notes.noMatches' : 'notes.sticky.empty')}</p>
      ) : (
        <div
          ref={boardRef}
          className="sticky-board"
          onDragOver={(e) => dragId && e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            drop(e.clientX, e.clientY)
          }}
        >
          {shown.map((note, index) => (
            <StickyCard
              key={note.id}
              note={note}
              autoFocus={note.id === createdId}
              dragging={note.id === dragId}
              canArrange={canArrange}
              onDragStart={() => setDragId(note.id)}
              onDragEnd={() => setDragId(null)}
              onMoveKey={(e) => {
                const moves: Record<string, number> = {
                  ArrowLeft: index - 1,
                  ArrowUp: index - 1,
                  ArrowRight: index + 1,
                  ArrowDown: index + 1,
                  Home: 0,
                  End: board.length - 1
                }
                if (!(e.key in moves)) return
                e.preventDefault()
                move(note.id, moves[e.key])
                setFocusId(note.id)
              }}
              onDelete={(empty) => (empty ? void useNoteStore.getState().removeNote(note.id) : onDelete(note.id))}
            />
          ))}
        </div>
      )}
    </section>
  )
}

interface StickyCardProps {
  note: Note
  autoFocus: boolean
  dragging: boolean
  canArrange: boolean
  onDragStart: () => void
  onDragEnd: () => void
  onMoveKey: (e: KeyboardEvent) => void
  /** `empty`: nothing is written in it, as typed so far (so there's nothing to confirm). */
  onDelete: (empty: boolean) => void
}

function StickyCard({
  note,
  autoFocus,
  dragging,
  canArrange,
  onDragStart,
  onDragEnd,
  onMoveKey,
  onDelete
}: StickyCardProps) {
  const { t } = useTranslation()
  const { title, body, setBody, flush, change } = useNoteDraft(note)
  const [picking, setPicking] = useState(false)
  // Only the handle starts a drag, so selecting text in the note still works.
  const [grabbed, setGrabbed] = useState(false)
  const color = stickyColor(note)

  // Letting go anywhere (not only on the handle) ends the grab. Not pointercancel: the browser sends that
  // when the drag itself starts, and the card must stay draggable until it's dropped (dragend).
  useEffect(() => {
    if (!grabbed) return
    const release = () => setGrabbed(false)
    window.addEventListener('pointerup', release)
    return () => window.removeEventListener('pointerup', release)
  }, [grabbed])

  return (
    <article
      className={`sticky-card${dragging ? ' dragging' : ''}`}
      style={{ background: color }}
      draggable={canArrange && grabbed}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', note.id)
        onDragStart()
      }}
      onDragEnd={() => {
        setGrabbed(false)
        onDragEnd()
      }}
    >
      <div className="sticky-card-bar">
        {canArrange && (
          <button
            type="button"
            className="sticky-card-handle"
            data-handle={note.id}
            aria-label={t('notes.sticky.move')}
            title={t('notes.sticky.move')}
            onPointerDown={() => setGrabbed(true)}
            onKeyDown={onMoveKey}
          >
            <DragHandleIcon />
          </button>
        )}
        <span className="sticky-card-spacer" />
        <button
          type="button"
          className="sticky-card-btn"
          aria-label={t('notes.sticky.color')}
          title={t('notes.sticky.color')}
          aria-expanded={picking}
          onClick={() => setPicking((p) => !p)}
        >
          <PaletteIcon />
        </button>
        {platform.capabilities.windows && platform.windows.openSticky && (
          <button
            type="button"
            className="sticky-card-btn"
            aria-label={t('notes.sticky.float')}
            title={t('notes.sticky.float')}
            onClick={() => {
              flush()
              void platform.windows.openSticky?.(note.id)
            }}
          >
            <PopOutIcon />
          </button>
        )}
        <button
          type="button"
          className="sticky-card-btn"
          aria-label={t('notes.editor.delete')}
          title={t('notes.editor.delete')}
          onClick={() => {
            flush()
            onDelete(!body.trim() && !title.trim())
          }}
        >
          <TrashIcon />
        </button>
      </div>
      {picking && (
        <div className="sticky-card-colors" role="group" aria-label={t('notes.sticky.color')}>
          {STICKY_COLORS.map((c, i) => (
            <button
              key={c}
              type="button"
              className="sticky-swatch"
              style={{ background: c }}
              aria-pressed={c === color}
              aria-label={t(`notes.sticky.colors.${COLOR_NAMES[i]}`)}
              title={t(`notes.sticky.colors.${COLOR_NAMES[i]}`)}
              onClick={() => {
                change({ color: c })
                setPicking(false)
              }}
            />
          ))}
        </div>
      )}
      <textarea
        className="sticky-card-text"
        value={body}
        maxLength={NOTE_BODY_MAX_LENGTH}
        placeholder={t('notes.sticky.placeholder')}
        aria-label={t('notes.sticky.textLabel')}
        autoFocus={autoFocus}
        onChange={(e) => setBody(e.target.value)}
        onBlur={flush}
      />
    </article>
  )
}

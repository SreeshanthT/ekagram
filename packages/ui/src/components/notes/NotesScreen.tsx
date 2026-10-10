import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { closeTo, navigate, useRoute } from '../../routing/navigation'
import { useNoteStore } from '../../state/noteStore'
import { useTaskStore } from '../../state/taskStore'
import { ConfirmDialog } from '../shared/ConfirmDialog'
import {
  ChecklistIcon,
  ChevronDownIcon,
  InboxIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  StickyNoteIcon
} from '../shared/icons'
import { NoteEditor, type EditorMode } from './NoteEditor'
import { StickyBoard } from './StickyBoard'
import { linkedTask, noteHeading, noteSnippet, tasksById, viewCounts, visibleNotes, type NoteView } from './noteList'
import '../todo/todo.css'
import './notes.css'

const VIEWS: { key: NoteView; labelKey: string; Icon: typeof InboxIcon }[] = [
  { key: 'all', labelKey: 'notes.view.all', Icon: InboxIcon },
  { key: 'pinned', labelKey: 'notes.view.pinned', Icon: PinIcon },
  { key: 'linked', labelKey: 'notes.view.linked', Icon: ChecklistIcon },
  { key: 'sticky', labelKey: 'notes.view.sticky', Icon: StickyNoteIcon }
]

/** Notes (#137): find a note on the left, write it in Markdown on the right. */
export function NotesScreen() {
  const { t } = useTranslation()
  const notes = useNoteStore((s) => s.notes)
  const loaded = useNoteStore((s) => s.loaded)
  const loadFailed = useNoteStore((s) => s.loadFailed)
  const load = useNoteStore((s) => s.load)
  const addNote = useNoteStore((s) => s.addNote)
  const removeNote = useNoteStore((s) => s.removeNote)
  const tasks = useTaskStore((s) => s.tasks)
  const tasksLoaded = useTaskStore((s) => s.loaded)
  const loadTasks = useTaskStore((s) => s.load)

  // The view and the note open in it: the URL (#235).
  const route = useRoute((s) => s.route)
  const view: NoteView = (route.screen === 'notes' && route.view) || 'all'
  const selectedId = route.screen === 'notes' ? (route.note ?? null) : null
  const go = (next: { view?: NoteView; note?: string | null }, replace = false) => {
    const v = next.view ?? view
    const note = next.note === undefined ? selectedId : next.note
    navigate({ screen: 'notes', ...(v !== 'all' ? { view: v } : {}), ...(note ? { note } : {}) }, { replace })
  }
  const setView = (v: NoteView) => go({ view: v })
  const setSelectedId = (id: string | null, replace = false) => go({ note: id }, replace)
  const [query, setQuery] = useState('')
  const [createdId, setCreatedId] = useState<string | null>(null)
  const [mode, setMode] = useState<EditorMode>('split')
  const [deleting, setDeleting] = useState<string | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  /** The note made with "New note" and not yet left: discarded on leaving if still empty. */
  const fresh = useRef<string | null>(null)

  useEffect(() => {
    if (!loaded) void load()
  }, [loaded, load])
  useEffect(() => {
    if (!tasksLoaded) void loadTasks()
  }, [tasksLoaded, loadTasks])

  /** Leaves the fresh note: deleted if nothing was written in it. Checked once the editor has saved
   *  what was typed (its own cleanup runs as it closes). */
  const leaveFresh = () => {
    const id = fresh.current
    fresh.current = null
    if (!id) return
    setTimeout(() => {
      const note = useNoteStore.getState().notes.find((n) => n.id === id)
      if (note && !note.title.trim() && !note.body.trim()) void useNoteStore.getState().removeNote(id)
    }, 0)
  }
  // Leaving the screen leaves the note too.
  useEffect(() => leaveFresh, [])

  const taskMap = useMemo(() => tasksById(tasks), [tasks])
  const shown = useMemo(() => visibleNotes(notes, taskMap, view, query), [notes, taskMap, view, query])
  const counts = useMemo(() => viewCounts(notes, taskMap), [notes, taskMap])
  const selected = notes.find((n) => n.id === selectedId) ?? null
  useEffect(() => {
    if (selectedId && loaded && !selected) go({ note: null }, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, loaded, selected])

  const select = (id: string) => {
    if (id === selectedId) return
    if (fresh.current !== id) leaveFresh()
    // Only a note just created takes the focus; picking one keeps it in the list.
    setCreatedId(null)
    setSelectedId(id)
  }

  const create = async () => {
    leaveFresh()
    const note = await addNote({
      kind: 'note',
      title: '',
      body: '',
      pinned: view === 'pinned'
    })
    if (!note) return
    setQuery('')
    fresh.current = note.id
    // A new note isn't linked to a task, so it's shown under All.
    go({ view: view === 'linked' ? 'all' : view, note: note.id })
    setCreatedId(note.id)
  }

  /** Arrow keys, Home and End move between notes in the list. */
  const onListKeyDown = (e: KeyboardEvent) => {
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('.note-list-item') ?? [])]
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const moves: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: buttons.length - 1 }
    if (!(e.key in moves) || buttons.length === 0) return
    e.preventDefault()
    buttons[Math.max(0, Math.min(buttons.length - 1, moves[e.key]))].focus()
  }

  const confirmDelete = async () => {
    const id = deleting
    setDeleting(null)
    if (!id) return
    if (fresh.current === id) fresh.current = null
    await removeNote(id)
    if (selectedId === id) closeTo({ screen: 'notes', ...(view !== 'all' ? { view } : {}) })
  }

  return (
    // On a phone an open note has the screen to itself, with a way back to the list (#249).
    <div className={`screen screen-wide notes-screen${selected && view !== 'sticky' ? ' note-open' : ''}`}>
      <aside className="task-sidebar notes-sidebar">
        <div className="task-sidebar-search">
          <SearchIcon />
          <input
            type="search"
            placeholder={t('notes.search')}
            aria-label={t('notes.search')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <nav className="task-sidebar-nav" aria-label={t('notes.viewsLabel')}>
          {VIEWS.map(({ key, labelKey, Icon }) => (
            <button
              key={key}
              type="button"
              className={`task-sidebar-item${view === key ? ' active' : ''}`}
              aria-current={view === key ? 'page' : undefined}
              onClick={() => {
                // The board replaces the list and editor: leaving the note open there.
                if (key === 'sticky') leaveFresh()
                setView(key)
              }}
            >
              <Icon />
              <span>{t(labelKey)}</span>
              {counts[key] > 0 && <span className="task-sidebar-count">{counts[key]}</span>}
            </button>
          ))}
        </nav>
      </aside>

      {view === 'sticky' ? (
        <StickyBoard
          notes={notes}
          tasks={taskMap}
          query={query}
          onClearQuery={() => setQuery('')}
          onDelete={setDeleting}
        />
      ) : (
        <>
          <div className="notes-list-pane">
            <div className="notes-header">
              <h1 className="screen-title">{t('notes.title')}</h1>
              <button type="button" className="btn btn-primary notes-new" onClick={() => void create()}>
                <PlusIcon />
                {t('notes.new')}
              </button>
            </div>
            {shown.length === 0 ? (
              <div className="note-empty">
                {loaded ? (
                  t(query ? 'notes.noMatches' : 'notes.empty')
                ) : loadFailed ? (
                  <>
                    <p>{t('notes.loadFailed')}</p>
                    <button type="button" className="btn btn-secondary" onClick={() => void load()}>
                      {t('notes.retry')}
                    </button>
                  </>
                ) : null}
              </div>
            ) : (
              <ul className="note-list" ref={listRef} onKeyDown={onListKeyDown} aria-label={t('notes.listLabel')}>
                {shown.map((note) => {
                  const task = linkedTask(note, taskMap)
                  const heading = noteHeading(note)
                  return (
                    <li key={note.id}>
                      <button
                        type="button"
                        className={`note-list-item${note.id === selectedId ? ' active' : ''}`}
                        aria-current={note.id === selectedId ? 'true' : undefined}
                        onClick={() => select(note.id)}
                      >
                        <span className="note-list-heading">
                          {note.kind === 'sticky' && (
                            <span className="note-list-swatch" style={{ background: note.color ?? undefined }} />
                          )}
                          <span className={heading ? undefined : 'note-untitled'}>
                            {heading || t('notes.untitled')}
                          </span>
                          {note.pinned && (
                            <span className="note-list-pin" title={t('notes.pinned')}>
                              <PinIcon />
                              <span className="sr-only">{t('notes.pinned')}</span>
                            </span>
                          )}
                        </span>
                        {note.title && note.body && <span className="note-list-snippet">{noteSnippet(note)}</span>}
                        {task && <span className="note-list-task">{task.title}</span>}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          <div className="notes-editor-pane">
            {selected && (
              <button
                type="button"
                className="notes-back"
                onClick={() => {
                  // A new note left empty goes, as it does leaving it any other way.
                  leaveFresh()
                  closeTo({ screen: 'notes', ...(view !== 'all' ? { view } : {}) })
                }}
              >
                <ChevronDownIcon />
                {t('notes.backToList')}
              </button>
            )}
            {selected ? (
              <NoteEditor
                key={selected.id}
                note={selected}
                tasks={tasks}
                mode={mode}
                onModeChange={setMode}
                onDelete={() => setDeleting(selected.id)}
                autoFocus={selected.id === createdId}
              />
            ) : (
              <p className="note-empty notes-editor-empty">{t('notes.pickOne')}</p>
            )}
          </div>
        </>
      )}

      {deleting && (
        <ConfirmDialog
          title={t('notes.deleteTitle')}
          message={t('notes.deleteMessage')}
          confirmLabel={t('notes.editor.delete')}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setDeleting(null)}
        />
      )}
    </div>
  )
}

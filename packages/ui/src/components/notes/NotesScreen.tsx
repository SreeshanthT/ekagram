import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useNoteStore } from '../../state/noteStore'
import { useTaskStore } from '../../state/taskStore'
import { ConfirmDialog } from '../shared/ConfirmDialog'
import { ChecklistIcon, InboxIcon, PinIcon, PlusIcon, SearchIcon, StickyNoteIcon } from '../shared/icons'
import { NoteEditor, type EditorMode } from './NoteEditor'
import { linkedTask, noteHeading, noteSnippet, visibleNotes, type NoteView } from './noteList'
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
  const load = useNoteStore((s) => s.load)
  const addNote = useNoteStore((s) => s.addNote)
  const removeNote = useNoteStore((s) => s.removeNote)
  const tasks = useTaskStore((s) => s.tasks)
  const tasksLoaded = useTaskStore((s) => s.loaded)
  const loadTasks = useTaskStore((s) => s.load)

  const [view, setView] = useState<NoteView>('all')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [createdId, setCreatedId] = useState<string | null>(null)
  const [mode, setMode] = useState<EditorMode>('split')
  const [deleting, setDeleting] = useState<string | null>(null)
  const listRef = useRef<HTMLUListElement>(null)

  useEffect(() => {
    if (!loaded) void load()
  }, [loaded, load])
  useEffect(() => {
    if (!tasksLoaded) void loadTasks()
  }, [tasksLoaded, loadTasks])

  const shown = useMemo(() => visibleNotes(notes, tasks, view, query), [notes, tasks, view, query])
  const counts = useMemo(
    () => Object.fromEntries(VIEWS.map(({ key }) => [key, visibleNotes(notes, tasks, key, '').length])),
    [notes, tasks]
  ) as Record<NoteView, number>
  const selected = notes.find((n) => n.id === selectedId) ?? null

  const create = async () => {
    const note = await addNote({
      kind: view === 'sticky' ? 'sticky' : 'note',
      title: '',
      body: '',
      pinned: view === 'pinned'
    })
    if (!note) return
    if (view === 'linked') setView('all')
    setQuery('')
    setSelectedId(note.id)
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
    await removeNote(id)
    if (selectedId === id) setSelectedId(null)
  }

  return (
    <div className="notes-screen">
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
              onClick={() => setView(key)}
            >
              <Icon />
              <span>{t(labelKey)}</span>
              {counts[key] > 0 && <span className="task-sidebar-count">{counts[key]}</span>}
            </button>
          ))}
        </nav>
      </aside>

      <div className="notes-list-pane">
        <div className="notes-header">
          <h1 className="screen-title">{t('notes.title')}</h1>
          <button type="button" className="btn btn-primary notes-new" onClick={() => void create()}>
            <PlusIcon />
            {t('notes.new')}
          </button>
        </div>
        {shown.length === 0 ? (
          <p className="note-empty">{loaded ? t(query ? 'notes.noMatches' : 'notes.empty') : ''}</p>
        ) : (
          <ul className="note-list" ref={listRef} onKeyDown={onListKeyDown} aria-label={t('notes.listLabel')}>
            {shown.map((note) => {
              const task = linkedTask(note, tasks)
              const heading = noteHeading(note)
              return (
                <li key={note.id}>
                  <button
                    type="button"
                    className={`note-list-item${note.id === selectedId ? ' active' : ''}`}
                    aria-current={note.id === selectedId ? 'true' : undefined}
                    onClick={() => {
                      // Only a note just created takes the focus; picking one keeps it in the list.
                      setCreatedId(null)
                      setSelectedId(note.id)
                    }}
                  >
                    <span className="note-list-heading">
                      {note.kind === 'sticky' && (
                        <span className="note-list-swatch" style={{ background: note.color ?? undefined }} />
                      )}
                      <span className={heading ? undefined : 'note-untitled'}>{heading || t('notes.untitled')}</span>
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

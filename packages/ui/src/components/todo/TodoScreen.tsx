import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Project, Task, TaskGroup, TaskUpdate } from '@ekagram/contract'
import { useTasks } from '../../hooks/useTasks'
import { useTaskStore } from '../../state/taskStore'
import { closeTo, navigate, useRoute } from '../../routing/navigation'
import type { TaskList as ListRoute } from '../../routing/routes'
import { useProjectStore } from '../../state/projectStore'
import { useFilterStore } from '../../state/filterStore'
import { useSessionStore } from '../../state/sessionStore'
import { useSettingsStore } from '../../state/settingsStore'
import { useTimerStore } from '../../state/timerStore'
import { todayIso, tomorrowIso, thisWeekDefaultIso, plannedDefaultIso } from '@ekagram/core'
import { TaskSidebar } from './TaskSidebar'
import { TaskListsSheet } from './TaskListsSheet'
import { TaskQuickAdd } from './TaskQuickAdd'
import { TaskList } from './TaskList'
import { TaskForm } from './TaskForm'
import { StatsBar } from './StatsBar'
import { TaskBulkToolbar } from './TaskBulkToolbar'
import { UndoToast } from './UndoToast'
import { ConfirmDialog } from '../shared/ConfirmDialog'
import { ChecklistIcon, ChevronDownIcon } from '../shared/icons'
import './todo.css'
import { useAiAccess } from '../../hooks/useAiRun'

const GROUP_LABEL_KEY: Record<TaskGroup, string> = {
  today: 'todo.groupLabel.today',
  tomorrow: 'todo.groupLabel.tomorrow',
  thisWeek: 'todo.groupLabel.thisWeek',
  planned: 'todo.groupLabel.planned',
  completed: 'todo.groupLabel.completed',
  all: 'todo.groupLabel.all'
}

const GROUP_DEFAULT_DUE_DATE: Record<TaskGroup, () => string> = {
  today: todayIso,
  tomorrow: tomorrowIso,
  thisWeek: thisWeekDefaultIso,
  planned: plannedDefaultIso,
  completed: todayIso,
  all: todayIso
}

const EMPTY_LABEL_KEY: Record<TaskGroup, string> = {
  today: 'todo.emptyLabel.today',
  tomorrow: 'todo.emptyLabel.tomorrow',
  thisWeek: 'todo.emptyLabel.thisWeek',
  planned: 'todo.emptyLabel.planned',
  completed: 'todo.emptyLabel.completed',
  all: 'todo.emptyLabel.all'
}

const UNDO_WINDOW_MS = 6000

export function TodoScreen() {
  const { t } = useTranslation()
  const { tasks, groups } = useTasks()
  const addTask = useTaskStore((s) => s.addTask)
  const updateTask = useTaskStore((s) => s.updateTask)
  const toggleComplete = useTaskStore((s) => s.toggleComplete)
  const togglePriority = useTaskStore((s) => s.togglePriority)
  const removeTask = useTaskStore((s) => s.removeTask)
  const restoreTask = useTaskStore((s) => s.restoreTask)
  const purgeTask = useTaskStore((s) => s.purgeTask)
  const reorderTasks = useTaskStore((s) => s.reorderTasks)

  const projects = useProjectStore((s) => s.projects)
  const projectsLoaded = useProjectStore((s) => s.loaded)
  const loadProjects = useProjectStore((s) => s.load)
  const addProject = useProjectStore((s) => s.addProject)
  const removeProject = useProjectStore((s) => s.removeProject)

  const filters = useFilterStore((s) => s.filters)
  const filtersLoaded = useFilterStore((s) => s.loaded)
  const loadFilters = useFilterStore((s) => s.load)
  const addFilter = useFilterStore((s) => s.addFilter)
  const removeFilter = useFilterStore((s) => s.removeFilter)

  const sessions = useSessionStore((s) => s.sessions)
  const sessionsLoaded = useSessionStore((s) => s.loaded)
  const loadSessions = useSessionStore((s) => s.load)
  const settings = useSettingsStore((s) => s.settings)
  // Focus mode: the undo toast doesn't interrupt an active session - the delete/undo-window
  // logic below is unaffected, only its visual popup is held back while running.
  const sessionActive = useTimerStore((s) => s.state.status === 'running')

  useEffect(() => {
    if (!projectsLoaded) loadProjects()
    if (!filtersLoaded) loadFilters()
    if (!sessionsLoaded) loadSessions()
  }, [projectsLoaded, loadProjects, filtersLoaded, loadFilters, sessionsLoaded, loadSessions])

  // Which list is shown, and the task open in it: the URL (#235).
  const route = useRoute((s) => s.route)
  const list: ListRoute = useMemo(() => (route.screen === 'tasks' ? route.list : { group: 'today' }), [route])
  const openTaskId = route.screen === 'tasks' ? route.task : undefined
  const activeGroup: TaskGroup = 'group' in list ? list.group : 'today'
  const activeProjectId = 'project' in list ? list.project : null
  const activeFilterId = 'filter' in list ? list.filter : null

  // On a phone the lists (groups, projects, filters, search) are a sheet opened from the title
  // (#248), closed by choosing one. Elsewhere they're the sidebar, always shown.
  const [listsOpen, setListsOpen] = useState(false)
  const closeLists = useCallback(() => setListsOpen(false), [])
  /** A choice made in the lists: it closes the sheet (if it's open) as well. */
  const chosen =
    <A extends unknown[]>(choose: (...args: A) => void) =>
    (...args: A) => {
      setListsOpen(false)
      choose(...args)
    }
  const goTo = (next: ListRoute) => navigate({ screen: 'tasks', list: next })
  const [searchQuery, setSearchQuery] = useState('')
  const [selectMode, setSelectMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [undoTasks, setUndoTasks] = useState<Task[]>([])
  const undoTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [deletingProject, setDeletingProject] = useState<Project | null>(null)

  const counts: Record<TaskGroup, number> = {
    today: groups.today.length,
    tomorrow: groups.tomorrow.length,
    thisWeek: groups.thisWeek.length,
    planned: groups.planned.length,
    completed: groups.completed.length,
    all: groups.all.length
  }

  const projectTasks = useMemo(() => {
    if (!activeProjectId) return null
    return tasks
      .filter((t) => t.projectId === activeProjectId)
      .sort((a, b) => Number(a.completed) - Number(b.completed) || a.order - b.order)
  }, [tasks, activeProjectId])

  const activeFilter = filters.find((f) => f.id === activeFilterId) ?? null

  // AND-match: a task must carry every tag the filter combines, not just any one of them.
  const filterTasks = useMemo(() => {
    if (!activeFilter) return null
    return tasks
      .filter((t) => activeFilter.tags.every((tag) => t.tags.includes(tag)))
      .sort((a, b) => Number(a.completed) - Number(b.completed) || a.order - b.order)
  }, [tasks, activeFilter])

  const searchResults = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    if (!query) return null
    return tasks.filter((t) => t.title.toLowerCase().includes(query))
  }, [tasks, searchQuery])

  const displayedTasks = searchResults ?? projectTasks ?? filterTasks ?? groups[activeGroup]
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null

  const title = searchResults
    ? t('todo.searchTitle', { query: searchQuery.trim() })
    : activeProject
      ? activeProject.name
      : activeFilter
        ? activeFilter.name
        : t(GROUP_LABEL_KEY[activeGroup])

  const emptyLabel = searchResults
    ? t('todo.emptyLabel.noMatches')
    : activeProject
      ? t('todo.emptyLabel.noProjectTasks')
      : activeFilter
        ? t('todo.emptyLabel.noFilterTasks')
        : t(EMPTY_LABEL_KEY[activeGroup])

  const showQuickAdd = !searchResults && !activeFilter && activeGroup !== 'completed'

  const incompleteInView = displayedTasks.filter((t) => !t.completed)
  const completedInView = displayedTasks.filter((t) => t.completed)
  const estimatedMinutes = incompleteInView.reduce((sum, t) => sum + t.estimatedPomodoros, 0) * settings.workDurationMin
  const viewTaskIds = new Set(displayedTasks.map((t) => t.id))
  const elapsedMinutes = Math.round(
    sessions.filter((s) => s.taskId && viewTaskIds.has(s.taskId)).reduce((sum, s) => sum + s.durationSeconds, 0) / 60
  )

  const ai = useAiAccess()
  /** The form opened with the assistant (the task item's AI button). */
  const [askingAi, setAskingAi] = useState(false)
  const tasksLoaded = useTaskStore((s) => s.loaded)
  const editingTask = openTaskId ? (tasks.find((t) => t.id === openTaskId) ?? null) : null
  useEffect(() => {
    if (openTaskId && tasksLoaded && !editingTask) navigate({ screen: 'tasks', list }, { replace: true })
  }, [openTaskId, tasksLoaded, editingTask, list])
  // A project or saved filter that's gone (deleted on another device, a stale link): back to Today.
  useEffect(() => {
    const gone =
      (activeProjectId && projectsLoaded && !projects.some((p) => p.id === activeProjectId)) ||
      (activeFilterId && filtersLoaded && !filters.some((f) => f.id === activeFilterId))
    if (gone)
      navigate(
        { screen: 'tasks', list: { group: 'today' }, ...(openTaskId ? { task: openTaskId } : {}) },
        { replace: true }
      )
  }, [activeProjectId, activeFilterId, projectsLoaded, filtersLoaded, projects, filters, openTaskId])
  const openEditForm = (task: Task) => {
    setAskingAi(false)
    navigate({ screen: 'tasks', list, task: task.id })
  }
  const openWithAi = (task: Task) => {
    setAskingAi(true)
    navigate({ screen: 'tasks', list, task: task.id })
  }
  const closeForm = () => closeTo({ screen: 'tasks', list })

  const handleQuickAdd = (title: string) =>
    addTask({
      title,
      dueDate: activeProject ? todayIso() : GROUP_DEFAULT_DUE_DATE[activeGroup](),
      projectId: activeProjectId ?? undefined
    })

  const handleSave = (input: TaskUpdate) => {
    if (!editingTask) return
    updateTask(editingTask.id, input)
    closeForm()
  }

  const handleChangeView = (group: TaskGroup) => {
    goTo({ group })
    setSearchQuery('')
  }

  // Deletes are soft: the rows survive until either handleUndo restores them or the undo window
  // lapses and they're purged for real. Replacing a still-pending undo purges the superseded
  // task(s) immediately, since their own undo window is being cut short. Single delete and bulk
  // delete both funnel through this - bulk just schedules undo for the whole batch at once,
  // rather than getting no safety net at all.
  const scheduleUndo = (tasks: Task[]) => {
    if (undoTimeout.current) {
      clearTimeout(undoTimeout.current)
      for (const t of undoTasks) purgeTask(t.id)
    }
    setUndoTasks(tasks)
    undoTimeout.current = setTimeout(() => {
      setUndoTasks([])
      for (const t of tasks) purgeTask(t.id)
    }, UNDO_WINDOW_MS)
  }

  const handleDelete = async (id: string) => {
    const removed = await removeTask(id)
    if (removed) scheduleUndo([removed])
  }

  const handleUndo = () => {
    if (undoTasks.length === 0) return
    if (undoTimeout.current) clearTimeout(undoTimeout.current)
    for (const t of undoTasks) restoreTask(t.id)
    setUndoTasks([])
  }

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const exitSelectMode = () => {
    setSelectMode(false)
    setSelectedIds(new Set())
  }

  const handleBulkComplete = () => {
    for (const id of selectedIds) toggleComplete(id)
    exitSelectMode()
  }

  const handleBulkDelete = async () => {
    const ids = [...selectedIds]
    exitSelectMode()
    const removed = (await Promise.all(ids.map((id) => removeTask(id)))).filter((t): t is Task => t !== undefined)
    if (removed.length > 0) scheduleUndo(removed)
  }

  // Project delete doesn't go through undo - unlike a task, reversing it cleanly would mean
  // restoring the project itself AND every task's projectId it nulled out, which is a much bigger
  // (and, once other tasks have been edited in the meantime, not always well-defined) thing to
  // undo. A confirmation naming the actual side effect upfront is the more honest tradeoff here.
  const projectTaskCount = (projectId: string) => tasks.filter((t) => t.projectId === projectId).length

  const confirmDeleteProject = () => {
    if (!deletingProject) return
    if (activeProjectId === deletingProject.id)
      navigate({ screen: 'tasks', list: { group: 'today' } }, { replace: true })
    removeProject(deletingProject.id)
    setDeletingProject(null)
  }

  // One set of lists: the sidebar, and on a phone the same inside the sheet.
  const sidebar = (
    <TaskSidebar
      active={activeGroup}
      counts={counts}
      onChangeView={chosen(handleChangeView)}
      searchQuery={searchQuery}
      onSearchChange={setSearchQuery}
      projects={projects}
      activeProjectId={activeProjectId}
      // Choosing one list clears the others first: only choosing one goes anywhere.
      onSelectProject={chosen((id: string | null) => id && goTo({ project: id }))}
      onAddProject={(name, color) => addProject({ name, color })}
      // The confirmation is a dialog of its own: the sheet makes way for it.
      onDeleteProject={chosen((id: string) => setDeletingProject(projects.find((p) => p.id === id) ?? null))}
      filters={filters}
      activeFilterId={activeFilterId}
      onSelectFilter={chosen((id: string | null) => id && goTo({ filter: id }))}
      onAddFilter={(name, tags) => addFilter({ name, tags })}
      onDeleteFilter={(id) => {
        if (activeFilterId === id) navigate({ screen: 'tasks', list: { group: 'today' } }, { replace: true })
        removeFilter(id)
      }}
    />
  )

  return (
    <div className="screen screen-wide todo-screen">
      {sidebar}
      {listsOpen && (
        <TaskListsSheet label={t('todo.lists')} onClose={closeLists}>
          {sidebar}
        </TaskListsSheet>
      )}

      <div className="todo-main">
        <div className="todo-header">
          <h1 className="screen-title">
            <span className="todo-title-text">{title}</span>
            {/* A phone's way to the lists (hidden elsewhere, where the sidebar shows them). */}
            <button
              type="button"
              className="todo-lists-button"
              aria-haspopup="dialog"
              aria-expanded={listsOpen}
              aria-label={t('todo.chooseList', { list: title })}
              onClick={() => setListsOpen(true)}
            >
              <span>{title}</span>
              <ChevronDownIcon />
            </button>
          </h1>
          <button
            className={`todo-select-toggle${selectMode ? ' active' : ''}`}
            onClick={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
            aria-label={t('todo.toggleSelectMode')}
            title={t('todo.selectTasks')}
          >
            <ChecklistIcon />
          </button>
        </div>

        <StatsBar
          estimatedMinutes={estimatedMinutes}
          tasksRemaining={incompleteInView.length}
          elapsedMinutes={elapsedMinutes}
          completedCount={completedInView.length}
        />

        {showQuickAdd && (
          <TaskQuickAdd
            groupLabel={activeProject ? activeProject.name : t(GROUP_LABEL_KEY[activeGroup])}
            onAdd={handleQuickAdd}
          />
        )}

        <TaskList
          tasks={displayedTasks}
          emptyLabel={emptyLabel}
          selectMode={selectMode}
          selectedIds={selectedIds}
          onToggle={toggleComplete}
          onEdit={openEditForm}
          onAskAi={ai.available && !ai.offline ? openWithAi : undefined}
          onDelete={handleDelete}
          onToggleSelect={toggleSelected}
          onTogglePriority={togglePriority}
          onReorder={reorderTasks}
        />
      </div>

      {editingTask && <TaskForm task={editingTask} startAsking={askingAi} onSave={handleSave} onClose={closeForm} />}

      <TaskBulkToolbar
        count={selectedIds.size}
        onComplete={handleBulkComplete}
        onDelete={handleBulkDelete}
        onCancel={exitSelectMode}
      />

      {deletingProject && (
        <ConfirmDialog
          title={t('todo.deleteProject.title', { name: deletingProject.name })}
          message={
            projectTaskCount(deletingProject.id) > 0
              ? t('todo.deleteProject.messageWithTasks', { count: projectTaskCount(deletingProject.id) })
              : t('todo.deleteProject.messageEmpty')
          }
          confirmLabel={t('todo.deleteProject.confirm')}
          onConfirm={confirmDeleteProject}
          onCancel={() => setDeletingProject(null)}
        />
      )}

      {undoTasks.length > 0 && !sessionActive && (
        <UndoToast
          message={
            undoTasks.length === 1
              ? t('todo.undoToast.singular', { title: undoTasks[0].title })
              : t('todo.undoToast.plural', { count: undoTasks.length })
          }
          onUndo={handleUndo}
        />
      )}
    </div>
  )
}

export interface Subtask {
  id: string
  title: string
  completed: boolean
}

export type RecurrenceType = 'daily' | 'weekly' | 'monthly' | 'custom'

export interface RecurrenceRule {
  type: RecurrenceType
  /** Repeat every N days - only meaningful (and required in practice) when type is 'custom'. */
  intervalDays?: number
  /** ISO date - once the next occurrence's due date would fall after this, recurrence stops. */
  endDate?: string | null
}

export interface Task {
  id: string
  title: string
  notes?: string
  /** ISO date, "YYYY-MM-DD" — drives Today/Tomorrow/This Week/Planned bucketing */
  dueDate: string
  completed: boolean
  createdAt: string
  completedAt: string | null
  estimatedPomodoros: number
  completedPomodoros: number
  priority: boolean
  subtasks: Subtask[]
  /** null = one-off. On completion, the next occurrence is auto-created and this instance stays completed. */
  recurrence: RecurrenceRule | null
  projectId: string | null
  /** Free-form, cross-cutting labels - distinct from (and orthogonal to) projects. */
  tags: string[]
  /** manual sort position within whatever list it's shown in; lower sorts first */
  order: number
  /** ISO datetime of the last local mutation (or calendar-driven pull) - drives last-write-wins
   *  conflict resolution against the linked Google Calendar event's own `updated` timestamp. */
  updatedAt: string
  /** Google Calendar event id once this task has been synced to the dedicated calendar; null if
   *  it has no due date, hasn't synced yet, or calendar sync has been disconnected. */
  calendarEventId: string | null
}

export type NewTask = Pick<Task, 'title' | 'dueDate'> &
  Partial<Pick<Task, 'notes' | 'estimatedPomodoros' | 'priority' | 'recurrence' | 'projectId' | 'subtasks' | 'tags'>>

export type TaskUpdate = Partial<Omit<Task, 'id' | 'createdAt'>>

export type TaskGroup = 'today' | 'tomorrow' | 'thisWeek' | 'planned' | 'completed' | 'all'

export interface Project {
  id: string
  name: string
  color: string
  createdAt: string
}

export type NewProject = Pick<Project, 'name' | 'color'>

/** A saved combination of tags (AND-matched: a task must carry every tag) for quick recall. */
export interface SavedFilter {
  id: string
  name: string
  tags: string[]
}

export type NewSavedFilter = Pick<SavedFilter, 'name' | 'tags'>

export type SessionPhase = 'work' | 'shortBreak' | 'longBreak'

export type TimerStatus = 'idle' | 'running' | 'paused'

/** countdown: counts down to 00:00 then advances the phase. countup: counts up from 00:00 until stopped manually. */
export type TimerCountMode = 'countdown' | 'countup'

export interface TimerState {
  status: TimerStatus
  phase: SessionPhase
  mode: TimerCountMode
  /** the number on the clock: seconds remaining (countdown) or seconds elapsed (countup) */
  displaySeconds: number
  /** total seconds for the current phase; 0 in countup mode, where there's no fixed target */
  durationSeconds: number
  /** how many work sessions completed since the last long break */
  sessionsCompleted: number
  linkedTaskId: string | null
}

export type SoundChoice = 'none' | 'tick' | 'rain' | 'white-noise'
export type ChimeChoice = 'bell' | 'digital' | 'soft-bell'
export type DialBackground = 'forest' | 'dusk' | 'ocean' | 'midnight' | 'blueGalaxy' | 'ambient'

export interface Settings {
  workDurationMin: number
  shortBreakDurationMin: number
  longBreakDurationMin: number
  sessionsBeforeLongBreak: number
  ambientSound: SoundChoice
  chimeSound: ChimeChoice
  ambientVolume: number
  chimeVolume: number
  dialBackground: DialBackground
  countMode: TimerCountMode
  /** Focus mode: auto-open the standalone Focus window as the enforced view when a session starts. */
  autoOpenFocusWindow: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  workDurationMin: 25,
  shortBreakDurationMin: 5,
  longBreakDurationMin: 15,
  sessionsBeforeLongBreak: 4,
  ambientSound: 'none',
  chimeSound: 'bell',
  ambientVolume: 0.5,
  chimeVolume: 0.6,
  dialBackground: 'blueGalaxy',
  countMode: 'countdown',
  autoOpenFocusWindow: false
}

/** Emitted by the main-process timer engine when a phase completes and the next one starts. */
export interface SessionCompleteEvent {
  completedPhase: SessionPhase
  nextPhase: SessionPhase
  linkedTaskId: string | null
}

/** A logged record of one completed work (focus) session, for daily focus-time stats. */
export interface FocusSession {
  id: string
  taskId: string | null
  startedAt: string
  durationSeconds: number
}

export interface BackupResult {
  success: boolean
  path?: string
  error?: string
}

export type ExportFormat = 'csv' | 'json'

/** JSON export writes one file; CSV export writes one file per table - hence `paths`, not `path`. */
export interface ExportResult {
  success: boolean
  paths?: string[]
  error?: string
}

export interface CalendarStatus {
  connected: boolean
  /** Name of the dedicated calendar the app created on the provider (e.g. "Ekagram Tasks"). */
  calendarName: string | null
  lastSyncedAt: string | null
  syncing: boolean
}

export interface CalendarSyncResult {
  status: CalendarStatus
  pushed: number
  pulled: number
  error?: string
}

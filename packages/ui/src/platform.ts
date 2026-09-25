import type {
  BackupResult,
  ExportFormat,
  ExportResult,
  FocusSession,
  NewProject,
  NewSavedFilter,
  NewTask,
  Project,
  SavedFilter,
  SessionCompleteEvent,
  Settings,
  Task,
  TaskUpdate,
  TimerState
} from '@ekagram/contract'

/**
 * Features that only some platforms offer. The UI hides (or swaps out) the controls for anything
 * a platform reports as unavailable, so adapters never need to fake them.
 */
export interface PlatformCapabilities {
  /** Separate always-on-top mini and focus windows (`windows.*`). */
  windows: boolean
  /** OS-wide keyboard shortcuts for the timer, shown as hints next to its controls. */
  globalShortcuts: boolean
  /** Backing up and restoring all data as a single file (`backup.*`). */
  fileBackup: boolean
  /** Exporting tasks and focus history as CSV/JSON (`dataExport.*`). */
  dataExport: boolean
}

/**
 * The only surface UI components, hooks and stores may use for platform access. Each app supplies
 * an implementation once at startup via `configurePlatform` - Electron IPC on desktop, REST +
 * IndexedDB on web.
 */
export interface PlatformApi {
  capabilities: PlatformCapabilities
  tasks: {
    getAll(): Promise<Task[]>
    create(input: NewTask): Promise<Task>
    update(id: string, updates: TaskUpdate): Promise<Task | null>
    delete(id: string): Promise<void>
    restore(id: string): Promise<Task | null>
    purge(id: string): Promise<void>
    completeRecurring(
      id: string,
      completedAt: string,
      nextOccurrence: NewTask
    ): Promise<{ completedTask: Task; nextTask: Task } | null>
  }
  settings: {
    get(): Promise<Settings>
    save(settings: Settings): Promise<Settings>
  }
  sessions: {
    getAll(): Promise<FocusSession[]>
  }
  projects: {
    getAll(): Promise<Project[]>
    create(input: NewProject): Promise<Project>
    delete(id: string): Promise<void>
  }
  filters: {
    getAll(): Promise<SavedFilter[]>
    create(input: NewSavedFilter): Promise<SavedFilter>
    delete(id: string): Promise<void>
  }
  windows: {
    openFocus(): Promise<void>
    openMini(): Promise<void>
  }
  backup: {
    export(): Promise<BackupResult>
    import(): Promise<BackupResult>
  }
  dataExport: {
    run(format: ExportFormat): Promise<ExportResult>
  }
  onboarding: {
    getCompleted(): Promise<boolean>
    complete(): Promise<void>
  }
  timer: {
    getState(): Promise<TimerState>
    start(taskId: string | null): Promise<void>
    pause(): Promise<void>
    resume(): Promise<void>
    skip(): Promise<void>
    reset(): Promise<void>
    onTick(callback: (state: TimerState) => void): () => void
    onSessionComplete(callback: (event: SessionCompleteEvent) => void): () => void
  }
}

let current: PlatformApi | null = null

/** Registers the app's platform implementation. Call once, before rendering. */
export function configurePlatform(api: PlatformApi): void {
  current = api
}

/**
 * The configured platform. Members are looked up on each access, so modules can import this at
 * load time and the app can call `configurePlatform` afterwards (but before anything uses it).
 */
export const platform: PlatformApi = new Proxy({} as PlatformApi, {
  get(_target, key) {
    if (!current) throw new Error('configurePlatform() must be called before the UI uses the platform')
    return current[key as keyof PlatformApi]
  }
})

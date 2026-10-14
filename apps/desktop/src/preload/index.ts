import { contextBridge, ipcRenderer } from 'electron'
import type { AiRunResult } from '@ekagram/contract/ai-stream'
import type {
  AccountResult,
  AccountStatus,
  AiChatResult,
  AiChatSubject,
  AiStatusResult,
  BackupResult,
  CalendarConnectionResult,
  CalendarConnectResult,
  CalendarEvent,
  CompleteSignInResult,
  DevicesResult,
  EventUpdate,
  ExportFormat,
  ExportResult,
  FirstSyncChoice,
  FocusSession,
  NewEvent,
  NewNote,
  NewProject,
  NewSavedFilter,
  NewTask,
  Note,
  NoteUpdate,
  Project,
  RemoteConfig,
  ShownAnnouncement,
  CatalogEntry,
  CatalogFileResult,
  CatalogPart,
  SavedFilter,
  SessionCompleteEvent,
  Settings,
  SignInInput,
  SignInProviders,
  SignInResult,
  SignUpInput,
  SignUpResult,
  Task,
  TaskUpdate,
  TimerState
} from '@ekagram/contract'

/** Numbers this window's AI requests, so each one's text reaches only its own caller. */
let aiRuns = 0

const api = {
  tasks: {
    getAll: (): Promise<Task[]> => ipcRenderer.invoke('tasks:getAll'),
    /** Tasks changed in another window (the capture window): reload them. */
    onChanged: (callback: () => void): (() => void) => {
      const listener = (): void => callback()
      ipcRenderer.on('tasks:changed', listener)
      return () => ipcRenderer.removeListener('tasks:changed', listener)
    },
    create: (input: NewTask): Promise<Task> => ipcRenderer.invoke('tasks:create', input),
    update: (id: string, updates: TaskUpdate): Promise<Task | null> => ipcRenderer.invoke('tasks:update', id, updates),
    delete: (id: string): Promise<void> => ipcRenderer.invoke('tasks:delete', id),
    restore: (id: string): Promise<Task | null> => ipcRenderer.invoke('tasks:restore', id),
    purge: (id: string): Promise<void> => ipcRenderer.invoke('tasks:purge', id),
    completeRecurring: (
      id: string,
      completedAt: string,
      nextOccurrence: NewTask
    ): Promise<{ completedTask: Task; nextTask: Task } | null> =>
      ipcRenderer.invoke('tasks:completeRecurring', id, completedAt, nextOccurrence)
  },
  settings: {
    get: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
    save: (settings: Settings): Promise<Settings> => ipcRenderer.invoke('settings:save', settings)
  },
  sessions: {
    getAll: (): Promise<FocusSession[]> => ipcRenderer.invoke('sessions:getAll')
  },
  projects: {
    getAll: (): Promise<Project[]> => ipcRenderer.invoke('projects:getAll'),
    create: (input: NewProject): Promise<Project> => ipcRenderer.invoke('projects:create', input),
    delete: (id: string): Promise<void> => ipcRenderer.invoke('projects:delete', id)
  },
  filters: {
    getAll: (): Promise<SavedFilter[]> => ipcRenderer.invoke('filters:getAll'),
    create: (input: NewSavedFilter): Promise<SavedFilter> => ipcRenderer.invoke('filters:create', input),
    delete: (id: string): Promise<void> => ipcRenderer.invoke('filters:delete', id)
  },
  events: {
    getAll: (): Promise<CalendarEvent[]> => ipcRenderer.invoke('events:getAll'),
    create: (input: NewEvent): Promise<CalendarEvent> => ipcRenderer.invoke('events:create', input),
    update: (id: string, updates: EventUpdate): Promise<CalendarEvent | null> =>
      ipcRenderer.invoke('events:update', id, updates),
    delete: (id: string): Promise<void> => ipcRenderer.invoke('events:delete', id),
    restore: (id: string): Promise<CalendarEvent | null> => ipcRenderer.invoke('events:restore', id),
    /** Events changed in another window: reload them. */
    onChanged: (callback: () => void): (() => void) => {
      const listener = (): void => callback()
      ipcRenderer.on('events:changed', listener)
      return () => ipcRenderer.removeListener('events:changed', listener)
    }
  },
  notes: {
    getAll: (): Promise<Note[]> => ipcRenderer.invoke('notes:getAll'),
    get: (id: string): Promise<Note | null> => ipcRenderer.invoke('notes:get', id),
    create: (input: NewNote): Promise<Note> => ipcRenderer.invoke('notes:create', input),
    update: (id: string, updates: NoteUpdate): Promise<Note | null> => ipcRenderer.invoke('notes:update', id, updates),
    delete: (id: string): Promise<void> => ipcRenderer.invoke('notes:delete', id),
    restore: (id: string): Promise<Note | null> => ipcRenderer.invoke('notes:restore', id),
    /** Notes changed in any window: reload them. */
    onChanged: (callback: () => void): (() => void) => {
      const listener = (): void => callback()
      ipcRenderer.on('notes:changed', listener)
      return () => ipcRenderer.removeListener('notes:changed', listener)
    }
  },
  windows: {
    openFocus: (): Promise<void> => ipcRenderer.invoke('windows:openFocus'),
    openMini: (): Promise<void> => ipcRenderer.invoke('windows:openMini'),
    openSticky: (noteId: string): Promise<void> => ipcRenderer.invoke('windows:openSticky', noteId)
  },
  backup: {
    export: (): Promise<BackupResult> => ipcRenderer.invoke('backup:export'),
    import: (): Promise<BackupResult> => ipcRenderer.invoke('backup:import')
  },
  dataExport: {
    run: (format: ExportFormat): Promise<ExportResult> => ipcRenderer.invoke('export:data', format)
  },
  account: {
    getStatus: (): Promise<AccountStatus> => ipcRenderer.invoke('account:getStatus'),
    signIn: (input: SignInInput): Promise<SignInResult> => ipcRenderer.invoke('account:signIn', input),
    providers: (): Promise<SignInProviders> => ipcRenderer.invoke('account:providers'),
    signInWithGoogle: (): Promise<SignInResult> => ipcRenderer.invoke('account:signInWithGoogle'),
    cancelGoogleSignIn: (): Promise<void> => ipcRenderer.invoke('account:cancelGoogleSignIn'),
    completeSignIn: (choice: FirstSyncChoice): Promise<CompleteSignInResult> =>
      ipcRenderer.invoke('account:completeSignIn', choice),
    cancelSignIn: (): Promise<void> => ipcRenderer.invoke('account:cancelSignIn'),
    signUp: (input: SignUpInput): Promise<SignUpResult> => ipcRenderer.invoke('account:signUp', input),
    signOut: (): Promise<void> => ipcRenderer.invoke('account:signOut'),
    syncNow: (): Promise<void> => ipcRenderer.invoke('account:syncNow'),
    exportData: (): Promise<ExportResult> => ipcRenderer.invoke('account:exportData'),
    listDevices: (): Promise<DevicesResult> => ipcRenderer.invoke('account:listDevices'),
    revokeDevice: (id: string): Promise<AccountResult> => ipcRenderer.invoke('account:revokeDevice', id),
    calendar: (): Promise<CalendarConnectionResult> => ipcRenderer.invoke('account:calendar'),
    connectCalendar: (): Promise<CalendarConnectResult> => ipcRenderer.invoke('account:connectCalendar'),
    cancelConnectCalendar: (): Promise<void> => ipcRenderer.invoke('account:cancelConnectCalendar'),
    disconnectCalendar: (): Promise<AccountResult> => ipcRenderer.invoke('account:disconnectCalendar'),
    syncCalendar: (): Promise<AccountResult> => ipcRenderer.invoke('account:syncCalendar'),
    requestDeletion: (): Promise<AccountResult> => ipcRenderer.invoke('account:requestDeletion'),
    cancelDeletion: (): Promise<AccountResult> => ipcRenderer.invoke('account:cancelDeletion'),
    refresh: (): Promise<void> => ipcRenderer.invoke('account:refresh'),
    onStatus: (callback: (status: AccountStatus) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, status: AccountStatus): void => callback(status)
      ipcRenderer.on('account:status', listener)
      return () => ipcRenderer.removeListener('account:status', listener)
    }
  },
  app: {
    info: (): Promise<{ platform: 'desktop'; version: string }> => ipcRenderer.invoke('app:info'),
    remoteConfig: (): Promise<RemoteConfig | null> => ipcRenderer.invoke('app:remoteConfig'),
    announcements: (): Promise<ShownAnnouncement[] | null> => ipcRenderer.invoke('app:announcements')
  },
  catalog: {
    list: (): Promise<CatalogEntry[] | null> => ipcRenderer.invoke('catalog:list'),
    // By id: the main process decides which file that is (and checks it).
    file: (item: CatalogEntry, part?: CatalogPart): Promise<CatalogFileResult> =>
      ipcRenderer.invoke('catalog:file', item.id, part)
  },
  ai: {
    status: (): Promise<AiStatusResult> => ipcRenderer.invoke('ai:status'),
    giveConsent: (providers: string[]): Promise<AccountResult> => ipcRenderer.invoke('ai:giveConsent', providers),
    withdrawConsent: (): Promise<AccountResult> => ipcRenderer.invoke('ai:withdrawConsent'),
    chat: (subject: AiChatSubject): Promise<AiChatResult> => ipcRenderer.invoke('ai:chat', subject),
    clearChat: (subject: AiChatSubject): Promise<AccountResult> => ipcRenderer.invoke('ai:clearChat', subject),
    clearAllChats: (): Promise<AccountResult> => ipcRenderer.invoke('ai:clearAllChats'),
    /** The request runs in the main process; its text comes back as `ai:delta` events for this run. */
    run: (
      feature: string,
      input: unknown,
      options: { onDelta?: (text: string) => void; signal?: AbortSignal } = {}
    ): Promise<AiRunResult> => {
      if (options.signal?.aborted) return Promise.resolve({ ok: false, reason: 'cancelled', partial: '' })
      const id = `${Date.now().toString(36)}-${++aiRuns}`
      const listener = (_event: Electron.IpcRendererEvent, runId: string, text: string): void => {
        if (runId === id) options.onDelta?.(text)
      }
      const stop = (): void => ipcRenderer.send('ai:cancel', id)
      ipcRenderer.on('ai:delta', listener)
      options.signal?.addEventListener('abort', stop, { once: true })
      return (ipcRenderer.invoke('ai:run', { id, feature, input }) as Promise<AiRunResult>).finally(() => {
        ipcRenderer.removeListener('ai:delta', listener)
        options.signal?.removeEventListener('abort', stop)
      })
    }
  },
  data: {
    /** Records changed outside this window (pulled from the server): reload what's shown. */
    onChanged: (callback: () => void): (() => void) => {
      const listener = (): void => callback()
      ipcRenderer.on('data:changed', listener)
      return () => ipcRenderer.removeListener('data:changed', listener)
    }
  },
  onboarding: {
    getCompleted: (): Promise<boolean> => ipcRenderer.invoke('onboarding:getCompleted'),
    complete: (): Promise<void> => ipcRenderer.invoke('onboarding:complete')
  },
  timer: {
    getState: (): Promise<TimerState> => ipcRenderer.invoke('timer:getState'),
    start: (taskId: string | null, eventId: string | null = null): Promise<void> =>
      ipcRenderer.invoke('timer:start', taskId, eventId),
    pause: (): Promise<void> => ipcRenderer.invoke('timer:pause'),
    resume: (): Promise<void> => ipcRenderer.invoke('timer:resume'),
    skip: (): Promise<void> => ipcRenderer.invoke('timer:skip'),
    reset: (): Promise<void> => ipcRenderer.invoke('timer:reset'),
    onTick: (callback: (state: TimerState) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: TimerState): void => callback(state)
      ipcRenderer.on('timer:tick', listener)
      return () => ipcRenderer.removeListener('timer:tick', listener)
    },
    onSessionComplete: (callback: (event: SessionCompleteEvent) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: SessionCompleteEvent): void => callback(payload)
      ipcRenderer.on('timer:sessionComplete', listener)
      return () => ipcRenderer.removeListener('timer:sessionComplete', listener)
    }
  }
}

export type Api = typeof api

contextBridge.exposeInMainWorld('api', api)

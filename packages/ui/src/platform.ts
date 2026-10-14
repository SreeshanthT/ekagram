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

/**
 * Features that only some platforms offer. The UI hides (or swaps out) the controls for anything
 * a platform reports as unavailable, so adapters never need to fake them.
 */
export interface PlatformCapabilities {
  /** Separate always-on-top mini and focus windows (desktop). */
  windows: boolean
  /** A full-screen focus view (`windows.openFocus`): its own window on desktop, the page in full
   *  screen on the web. */
  focusMode: boolean
  /** Running in a web browser: data lives in the browser, files are downloads and uploads. */
  browser: boolean
  /** OS-wide keyboard shortcuts for the timer, shown as hints next to its controls. */
  globalShortcuts: boolean
  /** Backing up and restoring all data as a single file (`backup.*`). */
  fileBackup: boolean
  /** Exporting tasks and focus history as CSV/JSON (`dataExport.*`). */
  dataExport: boolean
  /** Signing in to an Ekagram account and syncing (`account.*`); otherwise local-only. */
  accounts: boolean
  /** Signing out keeps the account's records on this device, for local use (desktop). Otherwise they're
   *  removed once synced (a browser, which may be shared). */
  signOutKeepsData: boolean
}

/**
 * The only surface UI components, hooks and stores may use for platform access. Each app supplies
 * an implementation once at startup via `configurePlatform` - Electron IPC on desktop, REST +
 * IndexedDB on web.
 */
/** Which Ekagram app this is (#159). */
export interface AppInfo {
  platform: 'web' | 'desktop'
  version: string
}

export interface AiRunOptions {
  onDelta?: (text: string) => void
  signal?: AbortSignal
}

export interface PlatformApi {
  capabilities: PlatformCapabilities
  tasks: {
    getAll(): Promise<Task[]>
    /** Tasks changed in another window of this app (the capture window, say); data.onChanged covers
     *  other devices and tabs. */
    onChanged(callback: () => void): () => void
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
  /** Calendar events (#141): series, one-off events and overrides, as stored (not expanded). */
  events: {
    getAll(): Promise<CalendarEvent[]>
    create(input: NewEvent): Promise<CalendarEvent>
    update(id: string, updates: EventUpdate): Promise<CalendarEvent | null>
    delete(id: string): Promise<void>
    /** Brings back an event deleted in this session (its overrides too), or null. */
    restore(id: string): Promise<CalendarEvent | null>
    /** Events changed in another window of this app (data.onChanged covers other devices and tabs). */
    onChanged(callback: () => void): () => void
  }
  /** Asks to show notifications (the web's event reminders); call it from a click. Resolves with the
   *  answer once it's given. Desktop needs none. */
  askNotificationPermission?(): Promise<NotificationPermission | 'unsupported'>
  /** Notes and sticky notes (#136). */
  notes: {
    getAll(): Promise<Note[]>
    /** One live note, or null. */
    get(id: string): Promise<Note | null>
    create(input: NewNote): Promise<Note>
    update(id: string, updates: NoteUpdate): Promise<Note | null>
    delete(id: string): Promise<void>
    /** Brings back a note deleted in this session, or null. */
    restore(id: string): Promise<Note | null>
    /** Notes changed in another window of this app (data.onChanged covers other devices and tabs). */
    onChanged(callback: () => void): () => void
  }
  windows: {
    openFocus(): Promise<void>
    openMini(): Promise<void>
    /** Leaves the focus view (closes its window on desktop; leaves full screen on the web). */
    closeFocus(): Promise<void>
    /** Floats a sticky note in its own always-on-top window (desktop only, #138). */
    openSticky?(noteId: string): Promise<void>
    /** The desktop capture window is shown again for a new capture (#139). */
    onCaptureOpened?(callback: () => void): () => void
  }
  backup: {
    export(): Promise<BackupResult>
    import(): Promise<BackupResult>
  }
  dataExport: {
    run(format: ExportFormat): Promise<ExportResult>
  }
  account: {
    getStatus(): Promise<AccountStatus>
    /** May ask what to do with this device's data first (`ok: 'choose'`): answer with completeSignIn. */
    signIn(input: SignInInput): Promise<SignInResult>
    /** Which browser sign-in methods (Google) the server offers. */
    providers(): Promise<SignInProviders>
    /** Signs in with Google in the browser; same outcomes as signIn. */
    signInWithGoogle(): Promise<SignInResult>
    cancelGoogleSignIn(): Promise<void>
    completeSignIn(choice: FirstSyncChoice): Promise<CompleteSignInResult>
    cancelSignIn(): Promise<void>
    signUp(input: SignUpInput): Promise<SignUpResult>
    signOut(): Promise<void>
    syncNow(): Promise<void>
    /** Saves everything the account holds as a JSON file (GDPR export). */
    exportData(): Promise<ExportResult>
    listDevices(): Promise<DevicesResult>
    /** Signs another device out. */
    revokeDevice(id: string): Promise<AccountResult>
    /** The account's Google Calendar connection (#146). */
    calendar(): Promise<CalendarConnectionResult>
    /** Connects through Google's consent page: the desktop resolves once Google has answered; the web
     *  app goes to the page (`redirected`) and finishes with finishCalendar when it comes back. */
    connectCalendar(): Promise<CalendarConnectResult>
    /** Stops waiting for Google's answer (desktop). */
    cancelConnectCalendar(): Promise<void>
    /** Finishes with what Google's page handed back to the web app. */
    finishCalendar?(state: string, code: string): Promise<CalendarConnectResult>
    /** Stops syncing with Google Calendar and removes Ekagram's access. */
    disconnectCalendar(): Promise<AccountResult>
    /** Syncs with Google Calendar soon (within a minute) rather than at the next turn. */
    syncCalendar(): Promise<AccountResult>
    /** Schedules the account's deletion (after a grace period); the date shows in the status. */
    requestDeletion(): Promise<AccountResult>
    cancelDeletion(): Promise<AccountResult>
    /** Re-reads the account's server-side state (a deletion scheduled elsewhere). */
    refresh(): Promise<void>
    onStatus(callback: (status: AccountStatus) => void): () => void
  }
  /** The AI assistant (#147, #151): signed-in accounts only, and only after consent. */
  ai: {
    status(): Promise<AiStatusResult>
    /** Agrees for exactly these services (the ids the consent showed). */
    giveConsent(providers: string[]): Promise<AccountResult>
    withdrawConsent(): Promise<AccountResult>
    /** Runs an AI feature (`breakdown`, ...): text streams to `onDelta`; a structured feature's
     *  answer is the result's `value`. Aborting `signal` stops it (and the provider). */
    run(feature: string, input: unknown, options?: AiRunOptions): Promise<AiRunResult>
    /** The "Ask doubts" conversation about a task or note (#150), as the server keeps it. */
    chat(subject: AiChatSubject): Promise<AiChatResult>
    /** Deletes that conversation from the server. */
    clearChat(subject: AiChatSubject): Promise<AccountResult>
    /** Deletes every conversation, including those about tasks and notes since deleted. */
    clearAllChats(): Promise<AccountResult>
  }
  /** This app, and what the team set for it remotely (#159). */
  app: {
    /** Which app this is and its version: what the config's minimum versions are compared with. */
    info(): Promise<AppInfo>
    /** The server's remote config, or null when it can't be reached (the app then keeps what it had,
     *  or the defaults). */
    remoteConfig(): Promise<RemoteConfig | null>
    /** The announcements meant for this app and account now (#160), or null when the server can't be
     *  reached. */
    announcements(): Promise<ShownAnnouncement[] | null>
    /** Gets the newest version of the app, where the app can do that itself (the web reloads into it). */
    update?(): Promise<void>
  }
  /** The content catalog (#156): sounds, chimes and dial backgrounds the team publishes. */
  catalog: {
    /** The published items: from the server when it answers, else the copy kept on this device;
     *  null when there's neither. */
    list(): Promise<CatalogEntry[] | null>
    /** An item's file (or a sound's picture or preview), from this device's copy or fetched (and
     *  kept) now. */
    file(item: CatalogEntry, part?: CatalogPart): Promise<CatalogFileResult>
  }
  data: {
    /** Records changed outside this window (e.g. pulled from the server): reload what's shown. */
    onChanged(callback: () => void): () => void
  }
  onboarding: {
    getCompleted(): Promise<boolean>
    complete(): Promise<void>
  }
  timer: {
    getState(): Promise<TimerState>
    /** Starts focusing, optionally on a task and/or for a calendar event (time-blocking). */
    start(taskId: string | null, eventId?: string | null): Promise<void>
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

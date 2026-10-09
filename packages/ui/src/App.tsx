import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { TimerScreen } from './components/timer/TimerScreen'
import { TodoScreen } from './components/todo/TodoScreen'
import { StatisticsScreen } from './components/stats/StatisticsScreen'
import { NotesScreen } from './components/notes/NotesScreen'
import { CalendarScreen } from './components/calendar/CalendarScreen'
import { SettingsScreen } from './components/settings/SettingsScreen'
import { MiniTimerBar } from './components/timer/MiniTimerBar'
import { AiConsentHost } from './components/ai/AiConsentDialog'
import { AssistantWidget } from './components/ai/AssistantWidget'
import { ToastContainer } from './components/shared/ToastContainer'
import { OnboardingWalkthrough } from './components/onboarding/OnboardingWalkthrough'
import { BarChartIcon, CalendarIcon, ChecklistIcon, NoteIcon, PlusIcon, SettingsIcon } from './components/shared/icons'
import { QuickCaptureDialog } from './components/capture/QuickCapture'
import { isCaptureShortcut } from './components/capture/capture'
import { useTimerSounds } from './hooks/useTimerSounds'
import { useOnboardingStore } from './state/onboardingStore'
import { useTaskStore } from './state/taskStore'
import { useProjectStore } from './state/projectStore'
import { useSessionStore } from './state/sessionStore'
import { useFilterStore } from './state/filterStore'
import { useNoteStore } from './state/noteStore'
import { useEventStore } from './state/eventStore'
import { useSettingsStore } from './state/settingsStore'
import { useAccountStore } from './state/accountStore'
import { platform } from './platform'
import { takeCalendarReturn } from './components/settings/calendarReturn'

/** Back from Google's calendar consent page (the web app, #146): open on Settings, where it shows. */
const openedFromCalendarConsent = takeCalendarReturn() !== null

type Screen = 'timer' | 'todo' | 'calendar' | 'notes' | 'stats' | 'settings'

const RAIL_ITEMS: { key: Screen; labelKey: string; Icon: typeof ChecklistIcon }[] = [
  { key: 'todo', labelKey: 'app.rail.tasks', Icon: ChecklistIcon },
  { key: 'calendar', labelKey: 'app.rail.calendar', Icon: CalendarIcon },
  { key: 'notes', labelKey: 'app.rail.notes', Icon: NoteIcon },
  { key: 'stats', labelKey: 'app.rail.stats', Icon: BarChartIcon },
  { key: 'settings', labelKey: 'app.rail.settings', Icon: SettingsIcon }
]

export function App() {
  const { t } = useTranslation()
  const [screen, setScreen] = useState<Screen>(openedFromCalendarConsent ? 'settings' : 'timer')
  const [timerMinimized, setTimerMinimized] = useState(false)
  const [previousScreen, setPreviousScreen] = useState<Screen>('todo')

  useTimerSounds()

  const onboardingCompleted = useOnboardingStore((s) => s.completed)
  const onboardingLoaded = useOnboardingStore((s) => s.loaded)
  const loadOnboarding = useOnboardingStore((s) => s.load)
  const completeOnboarding = useOnboardingStore((s) => s.complete)

  useEffect(() => {
    if (!onboardingLoaded) loadOnboarding()
  }, [onboardingLoaded, loadOnboarding])

  // Account and sync status, followed for the whole session: notices about it (e.g. a record kept on
  // this computer by a plan limit) must reach the user on any screen, not only in Settings.
  useEffect(() => (platform.capabilities.accounts ? useAccountStore.getState().connect() : undefined), [])

  // Records pulled from the server (or changed by another window): reload everything shown.
  useEffect(
    () =>
      platform.data.onChanged(() => {
        void useTaskStore.getState().load()
        void useProjectStore.getState().load()
        void useSessionStore.getState().load()
        void useFilterStore.getState().load()
        void useSettingsStore.getState().load()
        if (useNoteStore.getState().loaded) void useNoteStore.getState().load()
        if (useEventStore.getState().loaded) void useEventStore.getState().load()
      }),
    []
  )

  // Tasks made in another window of this app (the desktop's capture window), once they're shown.
  useEffect(
    () =>
      platform.tasks.onChanged(() => {
        if (useTaskStore.getState().loaded) void useTaskStore.getState().load()
      }),
    []
  )

  // Quick capture (#139), with the app focused. On the desktop the shortcut is also system-wide and
  // opens its own window; the system then takes the keys first, so this only answers if registering it
  // there failed (another app has it). Not over another dialog: two would answer Escape and Tab.
  const [capturing, setCapturing] = useState(false)
  const captureKind = useSettingsStore((s) => s.settings.quickCaptureKind)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isCaptureShortcut(e) || document.querySelector('[aria-modal="true"]')) return
      e.preventDefault()
      setCapturing(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Events changed in another window of this app, once they're shown.
  useEffect(
    () =>
      platform.events.onChanged(() => {
        if (useEventStore.getState().loaded) void useEventStore.getState().load()
      }),
    []
  )

  // Notes changed in another window of this app (a floating sticky note, say), once they're shown.
  useEffect(
    () =>
      platform.notes.onChanged(() => {
        if (useNoteStore.getState().loaded) void useNoteStore.getState().load()
      }),
    []
  )

  const showingFullTimer = screen === 'timer' && !timerMinimized
  const showRail = !showingFullTimer
  // One assistant per account: another account starts with its own conversation.
  const accountId = useAccountStore((s) => s.status.user?.id ?? null)

  const minimizeTimer = () => {
    setTimerMinimized(true)
    if (screen === 'timer') setScreen(previousScreen)
  }

  const restoreTimer = () => {
    setPreviousScreen(screen)
    setTimerMinimized(false)
    setScreen('timer')
  }

  return (
    <div className="app-shell">
      {showRail && (
        <nav className="app-rail">
          {RAIL_ITEMS.map(({ key, labelKey, Icon }) => (
            <button
              key={key}
              className={`app-rail-item${screen === key ? ' active' : ''}`}
              onClick={() => setScreen(key)}
              title={t(labelKey)}
            >
              <Icon />
              <span>{t(labelKey)}</span>
            </button>
          ))}
          <button
            className="app-rail-item app-rail-capture"
            onClick={() => setCapturing(true)}
            title={t('capture.railHint')}
            aria-keyshortcuts="Control+Alt+N"
          >
            <PlusIcon />
            <span>{t('app.rail.capture')}</span>
          </button>
        </nav>
      )}

      <div className="app-content">
        {screen === 'timer' && <TimerScreen onMinimize={minimizeTimer} />}
        {screen === 'todo' && <TodoScreen />}
        {screen === 'calendar' && <CalendarScreen onFocusStarted={restoreTimer} />}
        {screen === 'notes' && <NotesScreen />}
        {screen === 'stats' && <StatisticsScreen />}
        {screen === 'settings' && <SettingsScreen />}
      </div>

      {timerMinimized && <MiniTimerBar onExpand={restoreTimer} />}
      <AiConsentHost />
      <AssistantWidget key={accountId ?? 'none'} hidden={!showRail} />

      {!onboardingCompleted && <OnboardingWalkthrough onDone={completeOnboarding} />}

      {capturing && <QuickCaptureDialog defaultKind={captureKind} onClose={() => setCapturing(false)} />}

      <ToastContainer />
    </div>
  )
}

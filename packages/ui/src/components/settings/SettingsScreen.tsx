import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { navigate, useRoute } from '../../routing/navigation'
import type { DialBackground, ExportFormat, Settings } from '@ekagram/contract'
import { SETTINGS_LIMITS, chosenCatalogItem, type CatalogEntry } from '@ekagram/contract/constants'
import { useSettingsStore } from '../../state/settingsStore'
import { DIAL_BACKGROUND_URLS } from '../../assets/backgrounds'
import { platform } from '../../platform'
import { Select } from '../shared/Select'
import { ConfirmDialog } from '../shared/ConfirmDialog'
import { Button } from '../shared/Button'
import { AccountSection } from './AccountSection'
import { claimAccountFocus } from './calendarReturn'
import { useAccountStore } from '../../state/accountStore'
import { useCatalogFile, useCatalogStore, useProCatalog, usable } from '../../state/catalogStore'
import './settings.css'

/** The browser's notification permission, if it has notifications. */
const currentPermission = (): NotificationPermission | 'unsupported' =>
  typeof Notification === 'undefined' ? 'unsupported' : Notification.permission

const AMBIENT_OPTION_KEYS: { value: Settings['ambientSound']; labelKey: string }[] = [
  { value: 'none', labelKey: 'settings.ambientOptions.none' },
  { value: 'tick', labelKey: 'settings.ambientOptions.tick' },
  { value: 'rain', labelKey: 'settings.ambientOptions.rain' },
  { value: 'white-noise', labelKey: 'settings.ambientOptions.whiteNoise' }
]

const CHIME_OPTION_KEYS: { value: Settings['chimeSound']; labelKey: string }[] = [
  { value: 'bell', labelKey: 'settings.chimeOptions.bell' },
  { value: 'digital', labelKey: 'settings.chimeOptions.digital' },
  { value: 'soft-bell', labelKey: 'settings.chimeOptions.softBell' }
]

const DIAL_BACKGROUND_OPTIONS = Object.keys(DIAL_BACKGROUND_URLS) as DialBackground[]

/** A catalog item in a picker (#156): its value, so it can't be mistaken for a bundled one. */
const CATALOG_PREFIX = 'catalog:'

/** A catalog background's swatch: its name, and its image once it's the one chosen (a background is
 *  a full-size image, fetched and kept only when it's used). */
function CatalogSwatch({
  item,
  active,
  locked,
  lockedLabel,
  proLabel,
  onPick
}: {
  item: CatalogEntry
  active: boolean
  locked: boolean
  lockedLabel: string
  proLabel: string
  onPick: () => void
}) {
  const url = useCatalogFile(active && !locked ? item.id : null, 'theme')
  return (
    <button
      className={`settings-bg-swatch settings-bg-catalog${active ? ' active' : ''}${locked ? ' locked' : ''}`}
      style={url ? { backgroundImage: `url("${url}")` } : undefined}
      onClick={locked ? undefined : onPick}
      aria-disabled={locked || undefined}
      aria-label={locked ? `${item.name} (${lockedLabel})` : item.name}
      title={locked ? `${item.name} · ${lockedLabel}` : item.name}
    >
      {!url && <span className="settings-bg-name">{item.name.slice(0, 2)}</span>}
      {locked && <span className="settings-bg-lock">{proLabel}</span>}
    </button>
  )
}

const EXPORT_FORMAT_OPTIONS: { value: ExportFormat; label: string }[] = [
  { value: 'json', label: 'JSON' },
  { value: 'csv', label: 'CSV' }
]

const DURATION_PRESET_KEYS: {
  labelKey: string
  workDurationMin: number
  shortBreakDurationMin: number
}[] = [
  { labelKey: 'settings.presets.classic', workDurationMin: 25, shortBreakDurationMin: 5 },
  { labelKey: 'settings.presets.fiftyTwoSeventeen', workDurationMin: 52, shortBreakDurationMin: 17 }
]

type Category = 'general' | 'timer' | 'sounds' | 'account' | 'data'
const CATEGORY_KEY = 'ekagram.settingsCategory'

function savedCategory(): Category | null {
  try {
    return localStorage.getItem(CATEGORY_KEY) as Category | null
  } catch {
    return null
  }
}

/** Settings, by category: one at a time beside a list of them (a row of tabs on a narrow window). */
export function SettingsScreen() {
  const { t } = useTranslation()
  const AMBIENT_OPTIONS = AMBIENT_OPTION_KEYS.map((o) => ({ value: o.value, label: t(o.labelKey) }))
  const CHIME_OPTIONS = CHIME_OPTION_KEYS.map((o) => ({ value: o.value, label: t(o.labelKey) }))
  const DIAL_BACKGROUND_LABELS: Record<DialBackground, string> = {
    blueGalaxy: t('settings.dialBackgroundOptions.blueGalaxy'),
    ambient: t('settings.dialBackgroundOptions.ambient'),
    forest: t('settings.dialBackgroundOptions.forest'),
    dusk: t('settings.dialBackgroundOptions.dusk'),
    ocean: t('settings.dialBackgroundOptions.ocean'),
    midnight: t('settings.dialBackgroundOptions.midnight')
  }
  const DURATION_PRESETS = DURATION_PRESET_KEYS.map((p) => ({ ...p, label: t(p.labelKey) }))

  // The catalog's sounds, chimes and backgrounds (#156), beside the bundled ones; Pro ones are shown
  // to everyone, choosable with the Pro catalog.
  const catalog = useCatalogStore((s) => s.items)
  const proCatalog = useProCatalog()
  const catalogOptions = (type: CatalogEntry['type']) =>
    catalog
      .filter((i) => i.type === type)
      .map((i) => ({
        value: `${CATALOG_PREFIX}${i.id}`,
        label: i.name,
        badge: i.tier === 'pro' ? t('settings.catalog.pro') : undefined,
        disabled: !usable(i, proCatalog)
      }))
  /** The catalog item that's in use for a setting: chosen over the bundled value set now, listed, and
   *  usable here; null when the bundled one plays (or shows). */
  const inUse = (choice: Settings['ambientCatalogItem'], bundled: string) => {
    const id = chosenCatalogItem(choice, bundled)
    const item = id ? catalog.find((i) => i.id === id) : undefined
    return item && usable(item, proCatalog) ? item.id : null
  }
  /** What a picker shows: what plays. */
  const pickerValue = (choice: Settings['ambientCatalogItem'], bundled: string) => {
    const id = inUse(choice, bundled)
    return id ? `${CATALOG_PREFIX}${id}` : bundled
  }

  const stored = useSettingsStore((s) => s.settings)
  const loaded = useSettingsStore((s) => s.loaded)
  const load = useSettingsStore((s) => s.load)
  const save = useSettingsStore((s) => s.save)

  const [draft, setDraft] = useState<Settings>(stored)
  const [backupStatus, setBackupStatus] = useState<string | null>(null)
  const [confirmingRestore, setConfirmingRestore] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [exportFormat, setExportFormat] = useState<ExportFormat>('json')
  const [exportStatus, setExportStatus] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const signedIn = useAccountStore((st) => st.status.user !== null)
  const [notificationPermission, setNotificationPermission] = useState(currentPermission)

  // The platform's capabilities don't change while the app runs.
  const categories = useMemo<Category[]>(
    () => [
      'timer',
      'sounds',
      'general',
      ...(platform.capabilities.accounts ? (['account'] as const) : []),
      ...(platform.capabilities.fileBackup || platform.capabilities.dataExport ? (['data'] as const) : [])
    ],
    []
  )
  // The category is in the URL (#235); without one, the one last used. Back from Google's calendar
  // page (once), the Account category says how connecting went.
  const routeCategory = useRoute((s) => (s.route.screen === 'settings' ? s.route.category : undefined))
  const [fallback] = useState<Category>(() => {
    if (claimAccountFocus() && categories.includes('account')) return 'account'
    const saved = savedCategory()
    return saved && categories.includes(saved) ? saved : categories[0]
  })
  const category: Category = routeCategory && categories.includes(routeCategory) ? routeCategory : fallback
  const chooseCategory = (next: Category) => {
    navigate({ screen: 'settings', category: next })
    try {
      localStorage.setItem(CATEGORY_KEY, next)
    } catch {
      // Not remembered; nothing depends on it.
    }
  }
  /** Arrow keys (and Home/End) move between categories, as in any list of tabs. */
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]
    const index = categories.indexOf(category)
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? categories.length - 1
          : step
            ? (index + step + categories.length) % categories.length
            : null
    if (next === null) return
    e.preventDefault()
    chooseCategory(categories[next])
    document.getElementById(`settings-tab-${categories[next]}`)?.focus()
  }
  /** A category's panel: always there (so what's going on in it carries on), shown when chosen. */
  const panel = (c: Category) => ({
    id: `settings-panel-${c}`,
    role: 'tabpanel',
    'aria-labelledby': `settings-tab-${c}`,
    hidden: category !== c
  })

  useEffect(() => {
    if (!loaded) load()
  }, [loaded, load])

  useEffect(() => {
    setDraft(stored)
  }, [stored])

  const themeInUse = inUse(draft.themeCatalogItem, draft.dialBackground)
  const patch = (updates: Partial<Settings>) => {
    const next = { ...draft, ...updates }
    setDraft(next)
    save(next)
  }

  const activePreset = DURATION_PRESETS.find(
    (p) => p.workDurationMin === draft.workDurationMin && p.shortBreakDurationMin === draft.shortBreakDurationMin
  )

  const handleBackup = async () => {
    setBackupStatus(null)
    const result = await platform.backup.export()
    setBackupStatus(result.success ? t('settings.backedUpTo', { path: result.path }) : (result.error ?? null))
  }

  const handleRestore = async () => {
    setConfirmingRestore(false)
    setRestoring(true)
    setBackupStatus(null)
    // On success the app relaunches (desktop) or reloads (web), so this promise never resolves observably.
    try {
      const result = await platform.backup.import()
      if (!result.success) {
        setRestoring(false)
        if (result.error) setBackupStatus(result.error)
      }
    } catch (err) {
      console.error('Restore failed', err)
      setRestoring(false)
      setBackupStatus(t('settings.restoreFailed'))
    }
  }

  const handleExport = async () => {
    setExportStatus(null)
    setExporting(true)
    const result = await platform.dataExport.run(exportFormat)
    setExporting(false)
    if (result.success && result.paths) setExportStatus(t('settings.exportedTo', { paths: result.paths.join(', ') }))
    else if (result.error) setExportStatus(result.error)
  }

  return (
    <div className="screen settings-screen">
      <h1 className="screen-title">{t('settings.title')}</h1>

      <div className="settings-layout">
        <div
          className="settings-nav"
          role="tablist"
          aria-label={t('settings.nav.label')}
          aria-orientation="vertical"
          onKeyDown={onTabKey}
        >
          {categories.map((c) => (
            <button
              key={c}
              id={`settings-tab-${c}`}
              type="button"
              role="tab"
              aria-selected={category === c}
              aria-controls={`settings-panel-${c}`}
              tabIndex={category === c ? 0 : -1}
              className={category === c ? 'active' : undefined}
              onClick={() => chooseCategory(c)}
            >
              {t(`settings.nav.${c}`)}
            </button>
          ))}
        </div>

        <div className="settings-content">
          <div {...panel('general')}>
            <section className="settings-section">
              <h2>{t('settings.reminders')}</h2>
              {platform.askNotificationPermission && (
                <div className="settings-inline-row">
                  <span>{t('settings.reminderNotifications')}</span>
                  {notificationPermission === 'granted' ? (
                    <span className="settings-data-hint">{t('settings.notificationsOn')}</span>
                  ) : notificationPermission === 'denied' ? (
                    <span className="settings-data-hint">{t('settings.notificationsBlocked')}</span>
                  ) : (
                    <button
                      type="button"
                      className="settings-toggle-btn"
                      onClick={() => {
                        // Updated when the browser's prompt is answered, however long that takes.
                        void platform.askNotificationPermission?.().then(setNotificationPermission)
                      }}
                    >
                      {t('settings.allowNotifications')}
                    </button>
                  )}
                </div>
              )}
              {signedIn ? (
                <div className="settings-inline-row">
                  <span>{t('settings.reminderEmails')}</span>
                  <button
                    type="button"
                    className={`settings-toggle-btn${draft.reminderEmails ? ' active' : ''}`}
                    onClick={() => patch({ reminderEmails: !draft.reminderEmails })}
                    aria-pressed={draft.reminderEmails}
                  >
                    {draft.reminderEmails ? t('settings.on') : t('settings.off')}
                  </button>
                </div>
              ) : (
                platform.capabilities.accounts && (
                  <p className="settings-data-hint">{t('settings.reminderEmailsNeedAccount')}</p>
                )
              )}
              <p className="settings-data-hint">
                {t(platform.capabilities.browser ? 'settings.remindersHintWeb' : 'settings.remindersHintDesktop')}
              </p>
            </section>
            <section className="settings-section">
              <h2>{t('settings.quickCapture')}</h2>
              <div className="settings-inline-row">
                <span>{t('settings.quickCaptureKind')}</span>
                <Select
                  value={draft.quickCaptureKind}
                  options={[
                    { value: 'note', label: t('capture.kind.note') },
                    { value: 'task', label: t('capture.kind.task') }
                  ]}
                  onChange={(v) => patch({ quickCaptureKind: v })}
                />
              </div>
              <p className="settings-data-hint">
                {t(
                  platform.capabilities.globalShortcuts
                    ? 'settings.quickCaptureHintDesktop'
                    : 'settings.quickCaptureHintWeb'
                )}
              </p>
            </section>
          </div>

          <div {...panel('timer')}>
            <section className="settings-section">
              <h2>{t('settings.timerBackground')}</h2>

              <div className="settings-bg-row">
                <span className="settings-bg-label">{t('settings.dialBackground')}</span>
                <div className="settings-bg-swatches">
                  {DIAL_BACKGROUND_OPTIONS.map((bg) => (
                    <button
                      key={bg}
                      className={`settings-bg-swatch${draft.dialBackground === bg && !themeInUse ? ' active' : ''}`}
                      style={{ backgroundImage: `url("${DIAL_BACKGROUND_URLS[bg]}")` }}
                      onClick={() => patch({ dialBackground: bg, themeCatalogItem: null })}
                      aria-label={DIAL_BACKGROUND_LABELS[bg]}
                      title={DIAL_BACKGROUND_LABELS[bg]}
                    />
                  ))}
                  {catalog
                    .filter((i) => i.type === 'theme')
                    .map((item) => (
                      <CatalogSwatch
                        key={item.id}
                        item={item}
                        active={themeInUse === item.id}
                        locked={!usable(item, proCatalog)}
                        lockedLabel={t('settings.catalog.locked')}
                        proLabel={t('settings.catalog.pro')}
                        onPick={() => patch({ themeCatalogItem: { id: item.id, over: draft.dialBackground } })}
                      />
                    ))}
                </div>
              </div>
            </section>
            <section className="settings-section">
              <h2>{t('settings.durations')}</h2>

              <div className="settings-preset-row">
                {DURATION_PRESET_KEYS.map((preset) => (
                  <button
                    key={preset.labelKey}
                    type="button"
                    className={
                      activePreset?.workDurationMin === preset.workDurationMin &&
                      activePreset?.shortBreakDurationMin === preset.shortBreakDurationMin
                        ? 'active'
                        : ''
                    }
                    onClick={() =>
                      patch({
                        workDurationMin: preset.workDurationMin,
                        shortBreakDurationMin: preset.shortBreakDurationMin
                      })
                    }
                  >
                    {t(preset.labelKey)}
                  </button>
                ))}
                <button
                  type="button"
                  className={`settings-preset-custom${activePreset ? '' : ' active'}`}
                  tabIndex={-1}
                >
                  {t('settings.presets.custom')}
                </button>
              </div>

              <div className="settings-duration-row">
                <label>
                  {t('settings.focusLabel')}
                  <input
                    type="number"
                    min={SETTINGS_LIMITS.workDurationMin.min}
                    max={SETTINGS_LIMITS.workDurationMin.max}
                    value={draft.workDurationMin}
                    onChange={(e) =>
                      patch({
                        workDurationMin: Math.max(
                          SETTINGS_LIMITS.workDurationMin.min,
                          Number(e.target.value) || SETTINGS_LIMITS.workDurationMin.min
                        )
                      })
                    }
                  />
                </label>
                <label>
                  {t('settings.shortBreak')}
                  <input
                    type="number"
                    min={SETTINGS_LIMITS.shortBreakDurationMin.min}
                    max={SETTINGS_LIMITS.shortBreakDurationMin.max}
                    value={draft.shortBreakDurationMin}
                    onChange={(e) =>
                      patch({
                        shortBreakDurationMin: Math.max(
                          SETTINGS_LIMITS.shortBreakDurationMin.min,
                          Number(e.target.value) || SETTINGS_LIMITS.shortBreakDurationMin.min
                        )
                      })
                    }
                  />
                </label>
                <label>
                  {t('settings.longBreak')}
                  <input
                    type="number"
                    min={SETTINGS_LIMITS.longBreakDurationMin.min}
                    max={SETTINGS_LIMITS.longBreakDurationMin.max}
                    value={draft.longBreakDurationMin}
                    onChange={(e) =>
                      patch({
                        longBreakDurationMin: Math.max(
                          SETTINGS_LIMITS.longBreakDurationMin.min,
                          Number(e.target.value) || SETTINGS_LIMITS.longBreakDurationMin.min
                        )
                      })
                    }
                  />
                </label>
              </div>

              <label className="settings-inline-row">
                {t('settings.sessionsBeforeLongBreak')}
                <input
                  type="number"
                  min={SETTINGS_LIMITS.sessionsBeforeLongBreak.min}
                  max={SETTINGS_LIMITS.sessionsBeforeLongBreak.max}
                  value={draft.sessionsBeforeLongBreak}
                  onChange={(e) =>
                    patch({
                      sessionsBeforeLongBreak: Math.max(
                        SETTINGS_LIMITS.sessionsBeforeLongBreak.min,
                        Number(e.target.value) || SETTINGS_LIMITS.sessionsBeforeLongBreak.min
                      )
                    })
                  }
                />
              </label>
            </section>
            {platform.capabilities.focusMode && (
              <section className="settings-section">
                <h2>{t('settings.focusMode')}</h2>
                <div className="settings-inline-row">
                  <span>{t('settings.autoOpenFocusWindow')}</span>
                  <button
                    type="button"
                    className={`settings-toggle-btn${draft.autoOpenFocusWindow ? ' active' : ''}`}
                    onClick={() => patch({ autoOpenFocusWindow: !draft.autoOpenFocusWindow })}
                    aria-pressed={draft.autoOpenFocusWindow}
                  >
                    {draft.autoOpenFocusWindow ? t('settings.on') : t('settings.off')}
                  </button>
                </div>
              </section>
            )}
          </div>

          <div {...panel('sounds')}>
            <section className="settings-section">
              <h2>{t('settings.sound')}</h2>

              <div className="settings-inline-row">
                <span>{t('settings.ambientSoundDuringFocus')}</span>
                <Select
                  value={pickerValue(draft.ambientCatalogItem, draft.ambientSound)}
                  options={[...AMBIENT_OPTIONS, ...catalogOptions('sound')]}
                  onChange={(v) =>
                    v.startsWith(CATALOG_PREFIX)
                      ? (() => {
                          // A bundled sound to stand in (offline before it was kept, older apps).
                          const over = draft.ambientSound === 'none' ? 'rain' : draft.ambientSound
                          patch({
                            ambientCatalogItem: { id: v.slice(CATALOG_PREFIX.length), over },
                            ambientSound: over
                          })
                        })()
                      : patch({ ambientSound: v as Settings['ambientSound'], ambientCatalogItem: null })
                  }
                />
              </div>

              <label className="settings-slider-row">
                {t('settings.ambientVolume')}
                <input
                  type="range"
                  min={SETTINGS_LIMITS.volume.min}
                  max={SETTINGS_LIMITS.volume.max}
                  step={0.05}
                  value={draft.ambientVolume}
                  style={{ ['--range-progress' as string]: `${draft.ambientVolume * 100}%` }}
                  onChange={(e) => patch({ ambientVolume: Number(e.target.value) })}
                />
              </label>

              <div className="settings-inline-row">
                <span>{t('settings.sessionEndChime')}</span>
                <Select
                  value={pickerValue(draft.chimeCatalogItem, draft.chimeSound)}
                  options={[...CHIME_OPTIONS, ...catalogOptions('chime')]}
                  onChange={(v) =>
                    v.startsWith(CATALOG_PREFIX)
                      ? patch({ chimeCatalogItem: { id: v.slice(CATALOG_PREFIX.length), over: draft.chimeSound } })
                      : patch({ chimeSound: v as Settings['chimeSound'], chimeCatalogItem: null })
                  }
                />
              </div>

              <label className="settings-slider-row">
                {t('settings.chimeVolume')}
                <input
                  type="range"
                  min={SETTINGS_LIMITS.volume.min}
                  max={SETTINGS_LIMITS.volume.max}
                  step={0.05}
                  value={draft.chimeVolume}
                  style={{ ['--range-progress' as string]: `${draft.chimeVolume * 100}%` }}
                  onChange={(e) => patch({ chimeVolume: Number(e.target.value) })}
                />
              </label>
            </section>
          </div>

          {categories.includes('account') && (
            <div {...panel('account')}>
              <AccountSection />
            </div>
          )}

          <div {...panel('data')}>
            {platform.capabilities.fileBackup && (
              <section className="settings-section">
                <h2>{t('settings.data')}</h2>
                <p className="settings-data-hint">
                  {t(platform.capabilities.browser ? 'settings.dataHintBrowser' : 'settings.dataHint')}
                </p>

                <div className="settings-data-actions">
                  <Button variant="secondary" onClick={handleBackup}>
                    {t('settings.backupData')}
                  </Button>
                  <Button variant="secondary" onClick={() => setConfirmingRestore(true)} disabled={restoring}>
                    {restoring ? t('settings.restoring') : t('settings.restoreData')}
                  </Button>
                </div>

                {backupStatus && <p className="settings-data-status">{backupStatus}</p>}
              </section>
            )}

            {platform.capabilities.dataExport && (
              <section className="settings-section">
                <h2>{t('settings.export')}</h2>
                <p className="settings-data-hint">{t('settings.exportHint')}</p>

                <div className="settings-data-actions">
                  <Select value={exportFormat} options={EXPORT_FORMAT_OPTIONS} onChange={setExportFormat} />
                  <Button variant="secondary" onClick={handleExport} disabled={exporting}>
                    {exporting ? t('settings.exporting') : t('settings.exportData')}
                  </Button>
                </div>

                {exportStatus && <p className="settings-data-status">{exportStatus}</p>}
              </section>
            )}
          </div>
        </div>
      </div>

      {confirmingRestore && (
        <ConfirmDialog
          title={t('settings.restoreConfirm.title')}
          message={t(
            platform.capabilities.browser ? 'settings.restoreConfirm.messageBrowser' : 'settings.restoreConfirm.message'
          )}
          confirmLabel={t('settings.restoreConfirm.confirm')}
          onConfirm={handleRestore}
          onCancel={() => setConfirmingRestore(false)}
        />
      )}
    </div>
  )
}

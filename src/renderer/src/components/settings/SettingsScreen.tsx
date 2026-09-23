import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DialBackground, ExportFormat, Settings } from '@shared/types'
import { useSettingsStore } from '../../state/settingsStore'
import { useCalendarStore } from '../../state/calendarStore'
import { DIAL_BACKGROUND_URLS } from '../../assets/backgrounds'
import { platform } from '../../adapters/electronAdapter'
import { Select } from '../shared/Select'
import { ConfirmDialog } from '../shared/ConfirmDialog'
import { Button } from '../shared/Button'
import './settings.css'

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
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false)

  const calendarStatus = useCalendarStore((s) => s.status)
  const calendarLoaded = useCalendarStore((s) => s.loaded)
  const calendarConnecting = useCalendarStore((s) => s.connecting)
  const calendarSyncing = useCalendarStore((s) => s.syncing)
  const loadCalendar = useCalendarStore((s) => s.load)
  const connectCalendar = useCalendarStore((s) => s.connect)
  const disconnectCalendar = useCalendarStore((s) => s.disconnect)
  const syncCalendarNow = useCalendarStore((s) => s.syncNow)

  useEffect(() => {
    if (!loaded) load()
  }, [loaded, load])

  useEffect(() => {
    if (!calendarLoaded) loadCalendar()
  }, [calendarLoaded, loadCalendar])

  // Live-refreshes calendarStatus (e.g. lastSyncedAt) when the 15-minute background sync
  // completes while this screen happens to be open.
  useEffect(() => {
    return platform.calendar.onChanged((status) => useCalendarStore.setState({ status }))
  }, [])

  useEffect(() => {
    setDraft(stored)
  }, [stored])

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
    setBackupStatus(result.success ? t('settings.backedUpTo', { path: result.path }) : null)
  }

  const handleRestore = async () => {
    setConfirmingRestore(false)
    setRestoring(true)
    setBackupStatus(null)
    // On success the main process relaunches the app, so this promise never resolves observably.
    const result = await platform.backup.import()
    if (!result.success) {
      setRestoring(false)
      if (result.error) setBackupStatus(result.error)
    }
  }

  const handleDisconnectCalendar = async () => {
    setConfirmingDisconnect(false)
    await disconnectCalendar()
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

      <section className="settings-section">
        <h2>{t('settings.timerBackground')}</h2>

        <div className="settings-bg-row">
          <span className="settings-bg-label">{t('settings.dialBackground')}</span>
          <div className="settings-bg-swatches">
            {DIAL_BACKGROUND_OPTIONS.map((bg) => (
              <button
                key={bg}
                className={`settings-bg-swatch${draft.dialBackground === bg ? ' active' : ''}`}
                style={{ backgroundImage: `url("${DIAL_BACKGROUND_URLS[bg]}")` }}
                onClick={() => patch({ dialBackground: bg })}
                aria-label={DIAL_BACKGROUND_LABELS[bg]}
                title={DIAL_BACKGROUND_LABELS[bg]}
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
                patch({ workDurationMin: preset.workDurationMin, shortBreakDurationMin: preset.shortBreakDurationMin })
              }
            >
              {t(preset.labelKey)}
            </button>
          ))}
          <button type="button" className={`settings-preset-custom${activePreset ? '' : ' active'}`} tabIndex={-1}>
            {t('settings.presets.custom')}
          </button>
        </div>

        <div className="settings-duration-row">
          <label>
            {t('settings.focusLabel')}
            <input
              type="number"
              min={1}
              max={180}
              value={draft.workDurationMin}
              onChange={(e) => patch({ workDurationMin: Math.max(1, Number(e.target.value) || 1) })}
            />
          </label>
          <label>
            {t('settings.shortBreak')}
            <input
              type="number"
              min={1}
              max={60}
              value={draft.shortBreakDurationMin}
              onChange={(e) => patch({ shortBreakDurationMin: Math.max(1, Number(e.target.value) || 1) })}
            />
          </label>
          <label>
            {t('settings.longBreak')}
            <input
              type="number"
              min={1}
              max={90}
              value={draft.longBreakDurationMin}
              onChange={(e) => patch({ longBreakDurationMin: Math.max(1, Number(e.target.value) || 1) })}
            />
          </label>
        </div>

        <label className="settings-inline-row">
          {t('settings.sessionsBeforeLongBreak')}
          <input
            type="number"
            min={2}
            max={12}
            value={draft.sessionsBeforeLongBreak}
            onChange={(e) => patch({ sessionsBeforeLongBreak: Math.max(2, Number(e.target.value) || 2) })}
          />
        </label>
      </section>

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

      <section className="settings-section">
        <h2>{t('settings.sound')}</h2>

        <div className="settings-inline-row">
          <span>{t('settings.ambientSoundDuringFocus')}</span>
          <Select value={draft.ambientSound} options={AMBIENT_OPTIONS} onChange={(v) => patch({ ambientSound: v })} />
        </div>

        <label className="settings-slider-row">
          {t('settings.ambientVolume')}
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={draft.ambientVolume}
            style={{ ['--range-progress' as string]: `${draft.ambientVolume * 100}%` }}
            onChange={(e) => patch({ ambientVolume: Number(e.target.value) })}
          />
        </label>

        <div className="settings-inline-row">
          <span>{t('settings.sessionEndChime')}</span>
          <Select value={draft.chimeSound} options={CHIME_OPTIONS} onChange={(v) => patch({ chimeSound: v })} />
        </div>

        <label className="settings-slider-row">
          {t('settings.chimeVolume')}
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={draft.chimeVolume}
            style={{ ['--range-progress' as string]: `${draft.chimeVolume * 100}%` }}
            onChange={(e) => patch({ chimeVolume: Number(e.target.value) })}
          />
        </label>
      </section>

      <section className="settings-section">
        <h2>{t('settings.calendar.title')}</h2>
        <p className="settings-data-hint">{t('settings.calendar.hint')}</p>

        {calendarStatus.connected ? (
          <>
            <div className="settings-inline-row">
              <span>{t('settings.calendar.connectedAs', { name: calendarStatus.calendarName })}</span>
            </div>
            <p className="settings-data-status">
              {calendarStatus.lastSyncedAt
                ? t('settings.calendar.lastSynced', { time: new Date(calendarStatus.lastSyncedAt).toLocaleString() })
                : t('settings.calendar.neverSynced')}
            </p>
            <div className="settings-data-actions">
              <Button variant="secondary" onClick={syncCalendarNow} disabled={calendarSyncing}>
                {calendarSyncing ? t('settings.calendar.syncing') : t('settings.calendar.syncNow')}
              </Button>
              <Button variant="secondary" onClick={() => setConfirmingDisconnect(true)}>
                {t('settings.calendar.disconnect')}
              </Button>
            </div>
          </>
        ) : (
          <div className="settings-data-actions">
            <Button variant="secondary" onClick={connectCalendar} disabled={calendarConnecting}>
              {calendarConnecting ? t('settings.calendar.connecting') : t('settings.calendar.connect')}
            </Button>
          </div>
        )}
      </section>

      <section className="settings-section">
        <h2>{t('settings.data')}</h2>
        <p className="settings-data-hint">{t('settings.dataHint')}</p>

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

      {confirmingRestore && (
        <ConfirmDialog
          title={t('settings.restoreConfirm.title')}
          message={t('settings.restoreConfirm.message')}
          confirmLabel={t('settings.restoreConfirm.confirm')}
          onConfirm={handleRestore}
          onCancel={() => setConfirmingRestore(false)}
        />
      )}

      {confirmingDisconnect && (
        <ConfirmDialog
          title={t('settings.calendar.disconnectConfirm.title')}
          message={t('settings.calendar.disconnectConfirm.message')}
          confirmLabel={t('settings.calendar.disconnectConfirm.confirm')}
          onConfirm={handleDisconnectCalendar}
          onCancel={() => setConfirmingDisconnect(false)}
        />
      )}
    </div>
  )
}

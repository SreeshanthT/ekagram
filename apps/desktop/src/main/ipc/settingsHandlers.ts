import { ipcMain } from 'electron'
import { getSettings, saveSettings } from '../db'
import { broadcast } from '../windowManager'
import {
  DEFAULT_SETTINGS,
  SETTINGS_LIMITS,
  catalogChoiceSchema,
  chimeChoiceSchema,
  dialBackgroundSchema,
  soundChoiceSchema,
  quickCaptureKindSchema,
  timerCountModeSchema,
  type Settings
} from '@ekagram/contract'
import type { z } from 'zod'

// Uses the same limits and choices as the settings UI (SettingsScreen.tsx), via @ekagram/contract
// — re-checked here since IPC input can't be trusted to have gone through that UI at all. Out-of-range
// values are clamped (and unknown choices reset) rather than rejected, so a bad field never
// discards the rest of the user's settings.

function clampInt(value: unknown, limits: { min: number; max: number }, fallback: number): number {
  const n = Math.round(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(limits.max, Math.max(limits.min, n))
}

function clampVolume(value: unknown, fallback: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(SETTINGS_LIMITS.volume.max, Math.max(SETTINGS_LIMITS.volume.min, n))
}

function choice<S extends z.ZodEnum>(schema: S, value: unknown, fallback: z.infer<S>): z.infer<S> {
  const result = schema.safeParse(value)
  return result.success ? result.data : fallback
}

/** A catalog item chosen (#156), or null for the bundled choice. */
const catalogChoice = (value: unknown): Settings['ambientCatalogItem'] => {
  const result = catalogChoiceSchema.safeParse(value)
  return result.success ? result.data : null
}

function sanitizeSettings(input: Settings): Settings {
  return {
    workDurationMin: clampInt(input.workDurationMin, SETTINGS_LIMITS.workDurationMin, DEFAULT_SETTINGS.workDurationMin),
    shortBreakDurationMin: clampInt(
      input.shortBreakDurationMin,
      SETTINGS_LIMITS.shortBreakDurationMin,
      DEFAULT_SETTINGS.shortBreakDurationMin
    ),
    longBreakDurationMin: clampInt(
      input.longBreakDurationMin,
      SETTINGS_LIMITS.longBreakDurationMin,
      DEFAULT_SETTINGS.longBreakDurationMin
    ),
    sessionsBeforeLongBreak: clampInt(
      input.sessionsBeforeLongBreak,
      SETTINGS_LIMITS.sessionsBeforeLongBreak,
      DEFAULT_SETTINGS.sessionsBeforeLongBreak
    ),
    ambientSound: choice(soundChoiceSchema, input.ambientSound, DEFAULT_SETTINGS.ambientSound),
    chimeSound: choice(chimeChoiceSchema, input.chimeSound, DEFAULT_SETTINGS.chimeSound),
    ambientVolume: clampVolume(input.ambientVolume, DEFAULT_SETTINGS.ambientVolume),
    chimeVolume: clampVolume(input.chimeVolume, DEFAULT_SETTINGS.chimeVolume),
    dialBackground: choice(dialBackgroundSchema, input.dialBackground, DEFAULT_SETTINGS.dialBackground),
    countMode: choice(timerCountModeSchema, input.countMode, DEFAULT_SETTINGS.countMode),
    autoOpenFocusWindow: typeof input.autoOpenFocusWindow === 'boolean' ? input.autoOpenFocusWindow : false,
    quickCaptureKind: choice(quickCaptureKindSchema, input.quickCaptureKind, DEFAULT_SETTINGS.quickCaptureKind),
    reminderEmails: typeof input.reminderEmails === 'boolean' ? input.reminderEmails : false,
    ambientCatalogItem: catalogChoice(input.ambientCatalogItem),
    chimeCatalogItem: catalogChoice(input.chimeCatalogItem),
    themeCatalogItem: catalogChoice(input.themeCatalogItem)
  }
}

export function registerSettingsHandlers(): void {
  ipcMain.handle('settings:get', () => getSettings())
  ipcMain.handle('settings:save', async (_event, settings: Settings) => {
    const saved = await saveSettings(sanitizeSettings(settings))
    broadcast('settings:changed', saved)
    return saved
  })
}

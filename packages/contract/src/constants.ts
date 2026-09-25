import type { Settings } from './settings'

// Plain constants with no zod import, exposed as `@ekagram/contract/constants` so UI bundles can
// read them without pulling in zod (which also probes `new Function`, blocked by strict CSPs).
// Keep this module free of runtime imports.

/** Inclusive bounds for numeric settings - shared by settings UIs and every server/IPC boundary. */
export const SETTINGS_LIMITS = {
  workDurationMin: { min: 1, max: 180 },
  shortBreakDurationMin: { min: 1, max: 60 },
  longBreakDurationMin: { min: 1, max: 90 },
  sessionsBeforeLongBreak: { min: 2, max: 12 },
  volume: { min: 0, max: 1 }
} as const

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

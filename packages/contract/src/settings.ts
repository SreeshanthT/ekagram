import { z } from 'zod'
import { SETTINGS_LIMITS } from './constants'
import { timerCountModeSchema } from './timer'

export const soundChoiceSchema = z.enum(['none', 'tick', 'rain', 'white-noise'])
export type SoundChoice = z.infer<typeof soundChoiceSchema>

export const chimeChoiceSchema = z.enum(['bell', 'digital', 'soft-bell'])
export type ChimeChoice = z.infer<typeof chimeChoiceSchema>

export const dialBackgroundSchema = z.enum(['forest', 'dusk', 'ocean', 'midnight', 'blueGalaxy', 'ambient'])
export type DialBackground = z.infer<typeof dialBackgroundSchema>

const bounded = (limits: { min: number; max: number }) => z.number().int().min(limits.min).max(limits.max)
const volume = z.number().min(SETTINGS_LIMITS.volume.min).max(SETTINGS_LIMITS.volume.max)

/** A catalog item chosen instead of a bundled sound or background (#156); null for the bundled one.
 *  The bundled choice beside it stays, for when the item can't be had (offline before it was saved,
 *  unpublished, a Pro item without Pro) and for apps that don't know the catalog. `over` is that
 *  bundled choice as it was when the item was chosen: an app that doesn't know the catalog changes
 *  only the bundled setting, and then the two no longer match, so its (newer) choice wins. */
export const catalogChoiceSchema = z
  .object({ id: z.string().min(1).max(200), over: z.string().min(1).max(40) })
  .nullable()

/** What quick capture makes (#139). */
export const quickCaptureKindSchema = z.enum(['note', 'task'])
export type QuickCaptureKind = z.infer<typeof quickCaptureKindSchema>

export const settingsSchema = z.object({
  workDurationMin: bounded(SETTINGS_LIMITS.workDurationMin),
  shortBreakDurationMin: bounded(SETTINGS_LIMITS.shortBreakDurationMin),
  longBreakDurationMin: bounded(SETTINGS_LIMITS.longBreakDurationMin),
  sessionsBeforeLongBreak: bounded(SETTINGS_LIMITS.sessionsBeforeLongBreak),
  ambientSound: soundChoiceSchema,
  chimeSound: chimeChoiceSchema,
  ambientVolume: volume,
  chimeVolume: volume,
  dialBackground: dialBackgroundSchema,
  countMode: timerCountModeSchema,
  /** Focus mode: auto-open the standalone Focus window as the enforced view when a session starts. */
  autoOpenFocusWindow: z.boolean(),
  /** What quick capture makes unless switched (#139). */
  quickCaptureKind: quickCaptureKindSchema,
  /** Event reminders by email too, from the server (#144): for when no app is open. Signed in only. */
  reminderEmails: z.boolean(),
  /** Catalog items chosen over the bundled ambient sound, chime and dial background (#156). */
  ambientCatalogItem: catalogChoiceSchema,
  chimeCatalogItem: catalogChoiceSchema,
  themeCatalogItem: catalogChoiceSchema
})
export type Settings = z.infer<typeof settingsSchema>

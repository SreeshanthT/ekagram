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
  autoOpenFocusWindow: false,
  quickCaptureKind: 'note',
  reminderEmails: false,
  ambientCatalogItem: null,
  chimeCatalogItem: null,
  themeCatalogItem: null
}

/** Largest batch one sync push may carry; clients split bigger outboxes by count and by size. */
export const SYNC_PUSH_MAX_MUTATIONS = 500
/** Largest sync push body in bytes (the JSON as sent). Even one record at every field's maximum is far
 *  below it, so a client can always make progress by sending smaller batches. */
export const SYNC_PUSH_MAX_BYTES = 4 * 1024 * 1024

export const SYNC_PULL_DEFAULT_LIMIT = 500
/** Real-time sync (#245): GET /sync/events sends a comment this often, so proxies keep it open... */
export const SYNC_LIVE_HEARTBEAT_MS = 25_000
/** ...and a device hearing nothing for this long takes the stream for dead and reconnects. */
export const SYNC_LIVE_STALE_MS = 60_000
export const SYNC_PULL_MAX_LIMIT = 1000
/** A pull page also stops once its changes reach this many bytes (always at least one change), so a
 *  page of large records, such as long notes, stays a reasonable response. */
export const SYNC_PULL_MAX_BYTES = 4 * 1024 * 1024

/** Password length rules for accounts, enforced by the API and checked early by sign-up forms. */
export const PASSWORD_MIN_LENGTH = 10
export const PASSWORD_MAX_LENGTH = 128

/** How long a deletion request waits (and can be cancelled) before the account is erased for good. */
export const ACCOUNT_DELETION_GRACE_DAYS = 14

/** A task's title and notes (the API, the apps and quick capture all hold to these). */
export const TASK_TITLE_MAX_LENGTH = 500
export const TASK_NOTES_MAX_LENGTH = 5000
export const TASK_SUBTASKS_MAX = 200

/** A color as stored: "#rrggbb". */
export const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/

/** Notes (#136): a title fits one line; a body is long enough for real notes, bounded so a sync push of
 *  one note always fits (SYNC_PUSH_MAX_BYTES). */
export const NOTE_TITLE_MAX_LENGTH = 200
export const NOTE_BODY_MAX_LENGTH = 50_000

/** Calendar events (#141). */
export const EVENT_TITLE_MAX_LENGTH = 500
export const EVENT_NOTES_MAX_LENGTH = 5000
/** Reminders per event, and how far ahead one may be (four weeks, in minutes). */
export const EVENT_REMINDERS_MAX = 5
export const EVENT_REMINDER_MAX_MINUTES = 40_320
/** Occurrences one series may have removed on their own. */
export const EVENT_EXDATES_MAX = 1000

/** The version of what the AI consent says (#151). Bump it when what's sent, or how it's used, changes:
 *  everyone is asked again. */
export const AI_CONSENT_VERSION = 1

/** Task breakdown (#148): how much extra context it takes, and how many subtasks it suggests at most. */
export const AI_BREAKDOWN_CONTEXT_MAX_LENGTH = 500
export const AI_BREAKDOWN_MAX_SUBTASKS = 12

/** Notes (#149): a draft's prompt; how long a note can be to tidy (the whole note is rewritten, and the
 *  answer has to fit); how many tasks it finds in a note at most. */
export const AI_NOTE_PROMPT_MAX_LENGTH = 2000
export const AI_NOTE_TIDY_MAX_LENGTH = 12_000
export const AI_NOTE_TASKS_MAX = 20

/** "Ask doubts" (#150): a question's length; how much of the task or note goes with each question (the
 *  start of a longer note, marked as cut); how much of the conversation goes back with it (the most
 *  recent messages, within a budget); how many messages a conversation keeps. */
export const AI_ASK_QUESTION_MAX_LENGTH = 2000
export const AI_ASK_CONTEXT_MAX_CHARS = 16_000
export const AI_ASK_HISTORY_MAX_CHARS = 12_000
export const AI_CHAT_MAX_MESSAGES = 100

/** The assistant (#229): a message's length; its reply's; how many actions one answer may propose; and
 *  how much of the person's items (the workspace) goes with a message. */
export const AI_ASSISTANT_MESSAGE_MAX_LENGTH = 2000
export const AI_ASSISTANT_REPLY_MAX_LENGTH = 2000
export const AI_ASSISTANT_MAX_ACTIONS = 10
export const AI_ASSISTANT_WORKSPACE_MAX_LENGTH = 12_000
/** Every kind of action the assistant may propose (#229, #230): the schema's union is built over
 *  these, and the apps read only these. */
export const AI_ACTION_TYPES = [
  'create_task',
  'update_task',
  'delete_task',
  'create_event',
  'update_event',
  'delete_event',
  'create_note',
  'update_note',
  'delete_note'
] as const

/**
 * Remote config (#159): what the team can change without a release. Clients read it from GET /config
 * (cached for 5 minutes); admins change it in the dashboard (step-up, audited). A key with no stored
 * value has its default. Version keys are "major.minor.patch".
 */
export const REMOTE_CONFIG = {
  'ads.enabled': {
    kind: 'flag',
    default: false,
    description: 'Show ads to Free users (once ads exist, v0.12.0).'
  },
  'ai.enabled': {
    kind: 'flag',
    default: true,
    description: 'AI features, for everyone: off is the kill switch (the apps hide AI within minutes).'
  },
  'client.minVersion.desktop': {
    kind: 'version',
    default: '0.0.0',
    description: 'The oldest desktop app that may keep working; older ones are asked to update.'
  },
  'client.minVersion.web': {
    kind: 'version',
    default: '0.0.0',
    description: 'The oldest web app that may keep working; an older open tab is asked to reload.'
  },
  'client.minVersion.android': {
    kind: 'version',
    default: '0.0.0',
    description: 'The oldest Android app that may keep working; older ones are asked to update.'
  }
} as const satisfies Record<string, { kind: 'flag' | 'version'; default: boolean | string; description: string }>

export type RemoteConfigKey = keyof typeof REMOTE_CONFIG
export const REMOTE_CONFIG_KEYS = Object.keys(REMOTE_CONFIG) as RemoteConfigKey[]
/** Every key's value: a flag is a boolean, a version a string. */
export type RemoteConfig = {
  [K in RemoteConfigKey]: (typeof REMOTE_CONFIG)[K]['default'] extends boolean ? boolean : string
}

/** Every key at its default. */
export const REMOTE_CONFIG_DEFAULTS = Object.fromEntries(
  REMOTE_CONFIG_KEYS.map((key) => [key, REMOTE_CONFIG[key].default])
) as RemoteConfig

export const VERSION_PATTERN = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/

/** Orders "major.minor.patch[-pre-release]" versions: negative if a is older than b, 0 if the same,
 *  positive if newer. A pre-release comes before its release (1.2.0-beta.1 < 1.2.0), as in semver. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const dash = v.indexOf('-')
    const core = (dash < 0 ? v : v.slice(0, dash)).split('.').map((n) => Number.parseInt(n, 10) || 0)
    return { core, pre: dash < 0 ? null : v.slice(dash + 1) }
  }
  const [x, y] = [split(a), split(b)]
  for (let i = 0; i < 3; i++) if ((x.core[i] ?? 0) !== (y.core[i] ?? 0)) return (x.core[i] ?? 0) - (y.core[i] ?? 0)
  if (x.pre === y.pre) return 0
  if (x.pre === null) return 1
  if (y.pre === null) return -1
  return x.pre.localeCompare(y.pre, 'en', { numeric: true })
}

/** The remote config from an answer that may be old, partial or wrong: each key that's present and of
 *  the right kind, the default for the rest (an app never trusts a stranger's shape). */
export function readRemoteConfig(value: unknown): RemoteConfig {
  const source = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const out: Record<string, boolean | string> = { ...REMOTE_CONFIG_DEFAULTS }
  for (const key of REMOTE_CONFIG_KEYS) {
    const v = source[key]
    if (
      REMOTE_CONFIG[key].kind === 'flag' ? typeof v === 'boolean' : typeof v === 'string' && VERSION_PATTERN.test(v)
    ) {
      out[key] = v as boolean | string
    }
  }
  return out as RemoteConfig
}

/** Who an announcement (#160) can be for: the apps, and the plans (signed out counts as free). */
export const ANNOUNCEMENT_PLATFORMS = ['web', 'desktop', 'android'] as const
export const ANNOUNCEMENT_PLANS = ['free', 'pro'] as const

/** An announcement as an app shows it (#160): a banner over the app, or a modal it opens once. */
export interface ShownAnnouncement {
  id: string
  /** Changes when it's edited (a dismissal is of one version). */
  version: string
  title: string
  body: string
  kind: 'banner' | 'modal'
}

/** The announcements in a GET /announcements answer, keeping only well-formed ones; null when the
 *  answer isn't one at all. */
export function readAnnouncements(value: unknown): ShownAnnouncement[] | null {
  const list = value && typeof value === 'object' ? (value as { announcements?: unknown }).announcements : undefined
  if (!Array.isArray(list)) return null
  return list.filter(
    (a): a is ShownAnnouncement =>
      !!a &&
      typeof a === 'object' &&
      typeof a.id === 'string' &&
      typeof a.version === 'string' &&
      typeof a.title === 'string' &&
      typeof a.body === 'string' &&
      (a.kind === 'banner' || a.kind === 'modal')
  )
}

/** Catalog items that are an uploaded file (#155): ambient sounds, chimes for a phase's end, and timer
 *  themes. */
export const CATALOG_FILE_TYPES = ['sound', 'chime', 'theme'] as const
/** Catalog items that are a recipe the apps synthesize (#274): an ambient soundscape preset, and a
 *  synthesized end sound. They have no file. */
export const CATALOG_RECIPE_TYPES = ['soundscape', 'synth-chime'] as const
/** What the content catalog (#154) holds. */
export const CATALOG_TYPES = [...CATALOG_FILE_TYPES, ...CATALOG_RECIPE_TYPES] as const
export type CatalogFileType = (typeof CATALOG_FILE_TYPES)[number]
export type CatalogRecipeType = (typeof CATALOG_RECIPE_TYPES)[number]
export const isRecipeType = (type: string): type is CatalogRecipeType =>
  (CATALOG_RECIPE_TYPES as readonly string[]).includes(type)
/** A recipe item's `mime` in GET /catalog (it has no file). */
export const RECIPE_MIME = 'application/vnd.ekagram.recipe+json'
/** Free items download for everyone; Pro items need Pro. */
export const CATALOG_TIERS = ['free', 'pro'] as const

const MB = 1024 * 1024

/** Audio files as browsers name them (the same format can go by several names). Whatever it's called,
 *  the server checks what the file really holds. */
const AUDIO_MIMES = [
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/opus',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/vnd.wave',
  'audio/flac',
  'audio/x-flac',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/aac',
  'audio/webm',
  'video/webm'
] as const

/** A file's type by its extension, for when the browser gives none. */
export const CATALOG_EXTENSION_MIMES: Record<string, string> = {
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/opus',
  wav: 'audio/wav',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  webm: 'audio/webm',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp'
}

/** What a catalog file (#155) may be, by item type: checked on upload (type, size) and again on the
 *  file itself (what it really holds, its length or dimensions). Audio is stored as normalized MP3. */
export const CATALOG_UPLOAD_RULES = {
  sound: {
    mimes: AUDIO_MIMES,
    maxBytes: 80 * MB,
    minDurationMs: 5_000,
    maxDurationMs: 30 * 60_000
  },
  chime: {
    mimes: AUDIO_MIMES,
    maxBytes: 10 * MB,
    minDurationMs: 100,
    maxDurationMs: 15_000
  },
  theme: {
    mimes: ['image/png', 'image/jpeg', 'image/webp'],
    maxBytes: 10 * MB,
    minWidth: 1280,
    minHeight: 720,
    maxWidth: 8192,
    maxHeight: 8192
  }
} as const

/** What a catalog upload is for: an item's own file, or a sound's picture (shown in the apps' sound
 *  picker). */
export const CATALOG_UPLOAD_KINDS = ['file', 'image'] as const

/** A sound's picture: checked like a theme's image, then cropped to a square `size` px WebP. */
export const CATALOG_IMAGE_RULES = {
  types: ['sound'],
  mimes: ['image/png', 'image/jpeg', 'image/webp'],
  maxBytes: 5 * MB,
  minWidth: 128,
  minHeight: 128,
  maxWidth: 8192,
  maxHeight: 8192,
  size: 256
} as const

/** A published catalog item as the apps hold it (#156): GET /catalog's items (the type only: no zod). */
export type CatalogEntry = import('./catalog').CatalogItem

/** The catalog item a choice (#156) picks, if it still stands: made over the bundled value that's set
 *  now. Changed elsewhere since (by an app that doesn't know the catalog), the bundled value wins. */
export function chosenCatalogItem(choice: { id: string; over: string } | null, bundled: string): string | null {
  return choice && choice.over === bundled ? choice.id : null
}

/** The items in a GET /catalog answer, keeping only well-formed ones; null when it isn't one. */
export function readCatalog(value: unknown): CatalogEntry[] | null {
  const items = value && typeof value === 'object' ? (value as { items?: unknown }).items : undefined
  if (!Array.isArray(items)) return null
  const types: readonly string[] = CATALOG_TYPES
  const tiers: readonly string[] = CATALOG_TIERS
  return items
    .filter(
      (i): i is CatalogEntry =>
        !!i &&
        typeof i === 'object' &&
        typeof i.id === 'string' &&
        types.includes(i.type) &&
        typeof i.name === 'string' &&
        typeof i.category === 'string' &&
        tiers.includes(i.tier) &&
        Number.isInteger(i.version) &&
        Number.isInteger(i.sortOrder) &&
        typeof i.mime === 'string' &&
        Number.isInteger(i.sizeBytes) &&
        (i.durationMs === null || Number.isInteger(i.durationMs)) &&
        (i.checksum === null || typeof i.checksum === 'string') &&
        // A recipe item (#274) carries its recipe; the apps check it fully before playing it.
        (isRecipeType(i.type) ? !!i.recipe && typeof i.recipe === 'object' : true)
    )
    .map((i) => ({
      ...i,
      recipe: isRecipeType(i.type) ? i.recipe : null,
      // Missing from a catalog saved before sounds had pictures and previews.
      image: isImage(i.image) ? { version: i.image.version, checksum: i.image.checksum } : null,
      hasPreview: i.hasPreview === true
    }))
}

const isImage = (v: unknown): v is { version: number; checksum: string } =>
  !!v &&
  typeof v === 'object' &&
  Number.isInteger((v as { version?: unknown }).version) &&
  typeof (v as { checksum?: unknown }).checksum === 'string'

/** The parts of a catalog item an app downloads: its file, a sound's picture, a sound's preview (which
 *  anyone may play, Pro or not). */
export const CATALOG_PARTS = ['file', 'image', 'preview'] as const
export type CatalogPart = (typeof CATALOG_PARTS)[number]

/** Where an item's part is had from (`/catalog/:id/<route>`), the version it's kept under (a new one
 *  replaces the copy kept), what checks a download, and its type; null when the item has no such part. */
export function catalogPart(
  item: CatalogEntry,
  part: CatalogPart
): { route: string; version: number; checksum: string | null; mime: string } | null {
  // A recipe (#274) is synthesized: there's nothing to download.
  if (isRecipeType(item.type)) return null
  if (part === 'file') return { route: 'asset', version: item.version, checksum: item.checksum, mime: item.mime }
  if (part === 'image') {
    return item.image
      ? { route: 'image', version: item.image.version, checksum: item.image.checksum, mime: 'image/webp' }
      : null
  }
  // Made from the file: a new file, a new preview.
  return item.hasPreview ? { route: 'preview', version: item.version, checksum: null, mime: 'audio/mpeg' } : null
}

/** What getting a catalog item's file came to: its bytes, or why not. `stale`: the item changed or
 *  went (the catalog is out of date); `sign_in` / `pro_required`: a Pro item this account can't have. */
export type CatalogFileResult =
  | { ok: true; data: ArrayBuffer; mime: string }
  | { ok: false; reason: 'offline' | 'sign_in' | 'pro_required' | 'stale' | 'unavailable' }

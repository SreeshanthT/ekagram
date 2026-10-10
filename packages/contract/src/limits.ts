import type { DeletableSyncEntity } from './sync'

// The catalog of everything a plan can limit (#119), with no zod, so UI bundles can read it
// (`@ekagram/contract/limits`). Schemas for these live in entitlements.ts. Keep this module free of
// runtime imports.

type Plan = 'free' | 'pro'

interface LimitDefinition {
  /** `count`: a non-negative whole number, or null for unlimited. `flag`: on or off. */
  kind: 'count' | 'flag'
  /** For counts of synced records: the entity counted (live records only; deleted ones don't count). */
  entity?: DeletableSyncEntity
  /** Whether the server enforces it yet; the others are defined ahead of their feature. */
  enforced: boolean
  description: string
  defaults: Record<Plan, number | boolean | null>
}

/** A device that hasn't synced for this long stops holding one of the plan's sync places (#243). */
export const DEVICE_IDLE_DAYS = 7

export const LIMIT_CATALOG = {
  'devices.synced': {
    kind: 'count',
    enforced: true,
    description: `Devices that can sync at once (those that synced in the last ${DEVICE_IDLE_DAYS} days). Further devices sign in but do not sync.`,
    defaults: { free: 2, pro: null }
  },
  'projects.active': {
    kind: 'count',
    entity: 'project',
    enforced: true,
    description: 'Projects (not deleted).',
    defaults: { free: 5, pro: null }
  },
  'tasks.active': {
    kind: 'count',
    entity: 'task',
    enforced: true,
    description: 'Tasks, including completed ones (not deleted).',
    defaults: { free: 200, pro: null }
  },
  'savedFilters.active': {
    kind: 'count',
    entity: 'savedFilter',
    enforced: true,
    description: 'Saved filters (not deleted).',
    defaults: { free: 3, pro: null }
  },
  'history.days': {
    kind: 'count',
    enforced: false,
    description: 'Days of focus history shown in statistics. History is always kept.',
    defaults: { free: 90, pro: null }
  },
  'export.enabled': {
    kind: 'flag',
    enforced: false,
    description: 'Extra export formats. The full data export is always available.',
    defaults: { free: true, pro: true }
  },
  'ads.shown': {
    kind: 'flag',
    enforced: false,
    description: 'Show ads (never during a focus session).',
    defaults: { free: true, pro: false }
  },
  'notes.active': {
    kind: 'count',
    entity: 'note',
    enforced: true,
    description: 'Notes, sticky notes included (not deleted).',
    defaults: { free: 50, pro: null }
  },
  'events.active': {
    kind: 'count',
    enforced: false,
    description: 'Calendar events (not deleted).',
    defaults: { free: 100, pro: null }
  },
  'ai.requestsPerMonth': {
    kind: 'count',
    enforced: true,
    description: 'AI assistant requests per calendar month.',
    defaults: { free: 20, pro: 500 }
  },
  'catalog.pro': {
    kind: 'flag',
    enforced: false,
    description: 'Pro sounds and themes.',
    defaults: { free: false, pro: true }
  }
} as const satisfies Record<string, LimitDefinition>

export type LimitKey = keyof typeof LIMIT_CATALOG
export const LIMIT_KEYS = Object.keys(LIMIT_CATALOG) as LimitKey[]

/** The enforced limit on how many live records of each entity an account can have. */
export const ENTITY_LIMITS: Partial<Record<DeletableSyncEntity, LimitKey>> = Object.fromEntries(
  LIMIT_KEYS.flatMap((key) => {
    const definition: LimitDefinition = LIMIT_CATALOG[key]
    return definition.entity && definition.enforced ? [[definition.entity, key]] : []
  })
)

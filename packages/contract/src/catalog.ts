import { z } from 'zod'
import { CATALOG_TIERS, CATALOG_TYPES, CATALOG_UPLOAD_KINDS, isRecipeType } from './constants'
import { RECIPE_VERSION, SOUNDSCAPES, SOUNDSCAPE_ENGINES, SYNTH_CHIME_SOUNDS } from './soundscapes'

/** The content catalog (#154): sounds, chimes and timer themes the team publishes for the apps. */
export const catalogTypeSchema = z.enum(CATALOG_TYPES)
export const catalogTierSchema = z.enum(CATALOG_TIERS)

const level = z.number().min(0).max(1)

/** What a synthesized item (#274) is made of: an engine's preset as tuned, or an end sound. */
export const soundscapeRecipeSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('ambient'),
      v: z.literal(RECIPE_VERSION),
      engine: z.enum(SOUNDSCAPE_ENGINES),
      preset: z.string().min(1).max(40),
      mix: z.record(z.string(), level),
      drift: z.boolean()
    }),
    z.object({
      kind: z.literal('chime'),
      v: z.literal(RECIPE_VERSION),
      sound: z.enum(SYNTH_CHIME_SOUNDS),
      gain: level
    })
  ])
  .superRefine((r, ctx) => {
    if (r.kind !== 'ambient') return
    const engine = SOUNDSCAPES[r.engine]
    if (!engine.presets.some((p) => p.key === r.preset)) {
      ctx.addIssue({ code: 'custom', path: ['preset'], message: `${r.engine} has no preset ${r.preset}` })
    }
    const want = engine.layers.map((l) => l.id).sort()
    const got = Object.keys(r.mix).sort()
    if (want.join() !== got.join()) {
      ctx.addIssue({ code: 'custom', path: ['mix'], message: `The mix needs exactly: ${want.join(', ')}` })
    }
  })

/** A published item, as every app sees it. `version` changes when its file does (an app's cached
 *  copy of an older version is stale). */
export const catalogItemSchema = z.object({
  id: z.string(),
  type: catalogTypeSchema,
  name: z.string(),
  category: z.string(),
  tier: catalogTierSchema,
  version: z.number().int(),
  sortOrder: z.number().int(),
  mime: z.string(),
  sizeBytes: z.number().int(),
  /** Sounds and chimes: how long it plays; null for a theme. */
  durationMs: z.number().int().nullable(),
  /** The file's SHA-256 (hex), to check a download; null if not recorded. */
  checksum: z.string().nullable(),
  /** A sound's picture (GET /catalog/:id/image): its version changes when it's replaced, and its
   *  SHA-256 checks a download. Null without one. */
  image: z.object({ version: z.number().int(), checksum: z.string() }).nullable(),
  /** A sound has a short preview (GET /catalog/:id/preview) anyone can play, Pro or not. */
  hasPreview: z.boolean(),
  /** A synthesized item's recipe (#274); null for an item with a file. */
  recipe: soundscapeRecipeSchema.nullable()
})
export type CatalogItem = z.infer<typeof catalogItemSchema>

/** What an admin writes about an item (its file is uploaded separately, #155). */
export const catalogItemInputSchema = z
  .object({
    type: catalogTypeSchema,
    name: z.string().trim().min(1).max(80),
    category: z.string().trim().min(1).max(40),
    tier: catalogTierSchema,
    sortOrder: z.number().int().min(0).max(100_000),
    /** A synthesized item's recipe: required for one (#274), not allowed for an item with a file. */
    recipe: soundscapeRecipeSchema.nullable().optional()
  })
  .superRefine((input, ctx) => {
    const recipe = input.recipe ?? null
    if (isRecipeType(input.type) !== (recipe !== null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['recipe'],
        message: isRecipeType(input.type)
          ? 'A synthesized item needs its recipe.'
          : 'Only a synthesized item has a recipe.'
      })
    } else if (recipe && (recipe.kind === 'ambient') !== (input.type === 'soundscape')) {
      ctx.addIssue({ code: 'custom', path: ['recipe', 'kind'], message: 'The recipe doesn’t match the item’s type.' })
    }
  })
export type CatalogItemInput = z.infer<typeof catalogItemInputSchema>

/** An item's latest upload, while it isn't its file yet (or when it couldn't become it). */
export const catalogProcessingSchema = z.object({
  uploadId: z.string(),
  status: z.enum(['pending', 'queued', 'processing', 'failed']),
  /** Why it failed, to show the admin. */
  error: z.string().nullable()
})

/** An item as the dashboard shows it: drafts and items without a file too. */
export const adminCatalogItemSchema = catalogItemSchema.omit({ mime: true, sizeBytes: true }).extend({
  mime: z.string().nullable(),
  sizeBytes: z.number().int().nullable(),
  published: z.boolean(),
  /** Whether a file has been uploaded (an item can't be published without one). */
  hasAsset: z.boolean(),
  /** Its latest upload, while that's on its way (or failed); null otherwise. */
  processing: catalogProcessingSchema.nullable(),
  /** The same for its picture (sounds). */
  imageProcessing: catalogProcessingSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string()
})
export type AdminCatalogItem = z.infer<typeof adminCatalogItemSchema>

/** A short-lived link to an item's file. */
export const catalogAssetLinkSchema = z.object({ url: z.string(), expiresAt: z.string() })

/** Asking to upload an item's file (#155): what it is and how big. */
export const catalogUploadRequestSchema = z.object({
  mime: z.string().min(3).max(100),
  sizeBytes: z.number().int().min(1),
  /** The item's own file (the default), or a sound's picture. */
  kind: z.enum(CATALOG_UPLOAD_KINDS).default('file')
})

/** Where to upload it: a PUT to `url` with these headers, before `expiresAt`. */
export const catalogUploadSchema = z.object({
  uploadId: z.string(),
  url: z.string(),
  method: z.literal('PUT'),
  headers: z.record(z.string(), z.string()),
  expiresAt: z.string()
})

/** A new order for some items: theirs, first to last. */
export const catalogOrderSchema = z.object({ ids: z.array(z.string().min(1).max(200)).min(1).max(1000) })

import { z } from 'zod'
import { CATALOG_TIERS, CATALOG_TYPES, CATALOG_UPLOAD_KINDS } from './constants'

/** The content catalog (#154): sounds, chimes and timer themes the team publishes for the apps. */
export const catalogTypeSchema = z.enum(CATALOG_TYPES)
export const catalogTierSchema = z.enum(CATALOG_TIERS)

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
  hasPreview: z.boolean()
})
export type CatalogItem = z.infer<typeof catalogItemSchema>

/** What an admin writes about an item (its file is uploaded separately, #155). */
export const catalogItemInputSchema = z.object({
  type: catalogTypeSchema,
  name: z.string().trim().min(1).max(80),
  category: z.string().trim().min(1).max(40),
  tier: catalogTierSchema,
  sortOrder: z.number().int().min(0).max(100_000)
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

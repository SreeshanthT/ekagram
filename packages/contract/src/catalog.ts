import { z } from 'zod'
import { CATALOG_TIERS, CATALOG_TYPES } from './constants'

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
  checksum: z.string().nullable()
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

/** An item as the dashboard shows it: drafts and items without a file too. */
export const adminCatalogItemSchema = catalogItemSchema.omit({ mime: true, sizeBytes: true }).extend({
  mime: z.string().nullable(),
  sizeBytes: z.number().int().nullable(),
  published: z.boolean(),
  /** Whether a file has been uploaded (an item can't be published without one). */
  hasAsset: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string()
})
export type AdminCatalogItem = z.infer<typeof adminCatalogItemSchema>

/** A short-lived link to an item's file. */
export const catalogAssetLinkSchema = z.object({ url: z.string(), expiresAt: z.string() })

import { RECIPE_MIME } from '@ekagram/contract'
import { asc, desc, inArray } from 'drizzle-orm'
import type { Db, Tx } from '../db/client'
import { catalogItems, catalogUploads } from '../db/schema'

export type CatalogRow = typeof catalogItems.$inferSelect

/** Apps and the dashboard list items in the same order: by type, the order set, then name. */
export const LISTING = [
  asc(catalogItems.type),
  asc(catalogItems.sortOrder),
  asc(catalogItems.name),
  asc(catalogItems.id)
]

/** A published item, as every app sees it (a published item always has a file, so its details too, or
 *  it's synthesized from its recipe, #274). */
export const forApps = (row: CatalogRow) => ({
  id: row.id,
  type: row.type,
  name: row.name,
  category: row.category,
  tier: row.tier,
  version: row.version,
  sortOrder: row.sortOrder,
  mime: row.recipe ? RECIPE_MIME : (row.mime ?? 'application/octet-stream'),
  sizeBytes: row.sizeBytes ?? 0,
  durationMs: row.durationMs,
  checksum: row.checksum,
  image: row.imageKey && row.imageChecksum ? { version: row.imageVersion, checksum: row.imageChecksum } : null,
  hasPreview: row.previewKey !== null,
  recipe: row.recipe
})

type Processing = { uploadId: string; status: 'pending' | 'queued' | 'processing' | 'failed'; error: string | null }

type UploadKind = (typeof catalogUploads.$inferSelect)['kind']

/** Each item's latest upload of each kind (its file, its picture), if that isn't its file or picture
 *  yet (on its way, or failed). Keyed by `kind:itemId`. */
export async function processingOf(db: Db | Tx, ids: string[]): Promise<Map<string, Processing>> {
  if (ids.length === 0) return new Map()
  const rows = await db
    .selectDistinctOn([catalogUploads.itemId, catalogUploads.kind], {
      itemId: catalogUploads.itemId,
      kind: catalogUploads.kind,
      id: catalogUploads.id,
      status: catalogUploads.status,
      error: catalogUploads.error
    })
    .from(catalogUploads)
    .where(inArray(catalogUploads.itemId, ids))
    .orderBy(catalogUploads.itemId, catalogUploads.kind, desc(catalogUploads.createdAt))
  const out = new Map<string, Processing>()
  for (const row of rows) {
    if (row.status !== 'done') {
      out.set(processingKey(row.kind, row.itemId), { uploadId: row.id, status: row.status, error: row.error })
    }
  }
  return out
}

const processingKey = (kind: UploadKind, itemId: string) => `${kind}:${itemId}`

/** Any item, drafts and items without a file included, with its uploads on their way, if any. */
export const forAdmin = (row: CatalogRow, processing: Map<string, Processing>) => ({
  id: row.id,
  type: row.type,
  name: row.name,
  category: row.category,
  tier: row.tier,
  version: row.version,
  sortOrder: row.sortOrder,
  mime: row.mime,
  sizeBytes: row.sizeBytes,
  durationMs: row.durationMs,
  checksum: row.checksum,
  image: row.imageKey && row.imageChecksum ? { version: row.imageVersion, checksum: row.imageChecksum } : null,
  hasPreview: row.previewKey !== null,
  recipe: row.recipe,
  published: row.published,
  hasAsset: row.assetKey !== null,
  processing: processing.get(processingKey('file', row.id)) ?? null,
  imageProcessing: processing.get(processingKey('image', row.id)) ?? null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString()
})

/** One item for the dashboard, its upload looked up. */
export async function adminView(db: Db | Tx, row: CatalogRow) {
  return forAdmin(row, await processingOf(db, [row.id]))
}

import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CATALOG_UPLOAD_RULES } from '@ekagram/contract'
import { and, eq, inArray, lt, or, sql } from 'drizzle-orm'
import { audit } from '../admin/audit'
import type { Db } from '../db/client'
import { catalogItems, catalogUploads } from '../db/schema'
import type { Storage } from '../storage/storage'
import { MediaError, NORMALIZED_AUDIO, type MediaTools } from './media'

type Upload = typeof catalogUploads.$inferSelect
type Item = typeof catalogItems.$inferSelect

/** A worker that stopped mid-way (a crash, a deploy) leaves its upload to be taken again after this. */
const LEASE_MS = 10 * 60_000
/** Tries before an upload that keeps failing for reasons of the server's (not the file's) is given up. */
const MAX_ATTEMPTS = 3
/** An upload link nobody used: forgotten after a day. */
const ABANDONED_MS = 24 * 60 * 60_000

export interface ProcessingOptions {
  db: Db
  storage: Storage
  media: MediaTools
  now?: () => Date
  onError?: (err: unknown, uploadId: string) => void
}

const sha256 = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(file)
      .on('data', (d) => hash.update(d))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject)
  })

const seconds = (ms: number) => `${Math.round(ms / 100) / 10} s`

/** The file's details as the item will have them, or a MediaError saying why it can't be its file. */
async function prepare(
  item: Item,
  input: string,
  dir: string,
  media: MediaTools
): Promise<{ file: string; mime: string; extension: string; durationMs: number | null }> {
  const probe = await media.probe(input)
  if (item.type === 'theme') {
    const rules = CATALOG_UPLOAD_RULES.theme
    if (probe.kind !== 'image') throw new MediaError('This isn’t a PNG, JPEG or WebP image.')
    if (probe.width < rules.minWidth || probe.height < rules.minHeight) {
      throw new MediaError(
        `The image is ${probe.width}×${probe.height}; a theme needs at least ${rules.minWidth}×${rules.minHeight}.`
      )
    }
    if (probe.width > rules.maxWidth || probe.height > rules.maxHeight) {
      throw new MediaError(
        `The image is ${probe.width}×${probe.height}; a theme can be at most ${rules.maxWidth}×${rules.maxHeight}.`
      )
    }
    const extension = probe.format === 'jpeg' ? 'jpg' : probe.format
    return { file: input, mime: `image/${probe.format}`, extension, durationMs: null }
  }
  const rules = CATALOG_UPLOAD_RULES[item.type]
  if (probe.kind !== 'audio') throw new MediaError('This isn’t an audio file.')
  if (probe.durationMs < rules.minDurationMs || probe.durationMs > rules.maxDurationMs) {
    throw new MediaError(
      `It plays for ${seconds(probe.durationMs)}; a ${item.type} plays for ${seconds(rules.minDurationMs)} to ${seconds(rules.maxDurationMs)}.`
    )
  }
  const output = join(dir, `normalized.${NORMALIZED_AUDIO.extension}`)
  await media.normalizeAudio(input, output)
  const normalized = await media.probe(output)
  return {
    file: output,
    mime: NORMALIZED_AUDIO.mime,
    extension: NORMALIZED_AUDIO.extension,
    durationMs: normalized.kind === 'audio' ? normalized.durationMs : probe.durationMs
  }
}

/** Takes the next upload waiting (or one a stopped worker left), for this worker alone. */
async function claim(db: Db, at: Date): Promise<Upload | null> {
  const stale = new Date(at.getTime() - LEASE_MS)
  const [upload] = await db
    .update(catalogUploads)
    .set({ status: 'processing', lockedAt: at, attempts: sql`${catalogUploads.attempts} + 1`, updatedAt: at })
    .where(
      eq(
        catalogUploads.id,
        sql`(SELECT id FROM ${catalogUploads} WHERE ${or(
          eq(catalogUploads.status, 'queued'),
          and(eq(catalogUploads.status, 'processing'), lt(catalogUploads.lockedAt, stale))
        )} ORDER BY ${catalogUploads.createdAt} FOR UPDATE SKIP LOCKED LIMIT 1)`
      )
    )
    .returning()
  return upload ?? null
}

/** Marks it failed, for the admin to see why. */
async function fail(db: Db, upload: Upload, error: string, at: Date) {
  await db
    .update(catalogUploads)
    .set({ status: 'failed', error, lockedAt: null, updatedAt: at })
    .where(eq(catalogUploads.id, upload.id))
}

/** One upload, start to finish: checked, prepared, stored, and made its item's file. */
async function processOne(upload: Upload, { db, storage, media, now = () => new Date() }: ProcessingOptions) {
  const [item] = await db.select().from(catalogItems).where(eq(catalogItems.id, upload.itemId))
  if (!item) return
  const dir = await mkdtemp(join(tmpdir(), 'ekagram-catalog-'))
  let finalKey: string | null = null
  try {
    const input = join(dir, 'upload')
    await storage.download(upload.key, input)
    const prepared = await prepare(item, input, dir, media)
    const { size } = await stat(prepared.file)
    const checksum = await sha256(prepared.file)
    // A new key for every file: an app with the old version cached never gets the new one by mistake.
    finalKey = `catalog/${item.id}/${randomUUID()}.${prepared.extension}`
    await storage.upload(finalKey, prepared.file, prepared.mime)

    const replaced = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(catalogItems).where(eq(catalogItems.id, item.id)).for('update')
      const [latest] = await tx
        .select({ status: catalogUploads.status })
        .from(catalogUploads)
        .where(eq(catalogUploads.id, upload.id))
      // Gone meanwhile (the item deleted), or another upload took its place: this file isn't needed.
      if (!current || latest?.status !== 'processing') return { applied: false as const }
      const at = now()
      const [updated] = await tx
        .update(catalogItems)
        .set({
          assetKey: finalKey,
          mime: prepared.mime,
          sizeBytes: size,
          durationMs: prepared.durationMs,
          checksum,
          version: current.version + 1,
          updatedAt: at
        })
        .where(eq(catalogItems.id, current.id))
        .returning()
      await tx
        .update(catalogUploads)
        .set({ status: 'done', error: null, lockedAt: null, updatedAt: at })
        .where(eq(catalogUploads.id, upload.id))
      const file = (row: Item) => ({
        assetKey: row.assetKey,
        version: row.version,
        mime: row.mime,
        sizeBytes: row.sizeBytes,
        durationMs: row.durationMs
      })
      await audit(tx, upload.createdBy, 'catalog.file', `catalog:${current.id}`, file(current), file(updated!))
      return { applied: true as const, previous: current.assetKey }
    })
    if (!replaced.applied) {
      await storage.deleteObject(finalKey)
    } else if (replaced.previous) {
      // The file it replaced: apps holding its link can finish (links name the old key), new ones get
      // the new version. Removing it can wait for a failure to be retried another time.
      await storage.deleteObject(replaced.previous).catch(() => {})
    }
  } catch (err) {
    if (finalKey) await storage.deleteObject(finalKey).catch(() => {})
    throw err
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/**
 * Processes catalog uploads (#155) until none are waiting: each one checked for what it really is
 * (ffprobe), audio brought to a steady loudness, then stored as its item's new file (a new version)
 * and the upload removed. Every instance may run it: an upload is claimed first, and one a stopped
 * worker left is taken again after LEASE_MS. Returns how many it finished.
 */
export async function processCatalogUploads(options: ProcessingOptions): Promise<number> {
  const { db, storage, now = () => new Date(), onError } = options
  await forgetAbandoned(options)
  let finished = 0
  for (;;) {
    const upload = await claim(db, now())
    if (!upload) return finished
    try {
      await processOne(upload, options)
    } catch (err) {
      if (err instanceof MediaError) {
        await fail(db, upload, err.message, now())
      } else {
        onError?.(err, upload.id)
        // The server's trouble, not the file's: try again later, a few times.
        if (upload.attempts >= MAX_ATTEMPTS) {
          await fail(db, upload, 'The server couldn’t process this file. Try uploading it again.', now())
        } else {
          await db
            .update(catalogUploads)
            .set({ status: 'queued', lockedAt: null, updatedAt: now() })
            .where(eq(catalogUploads.id, upload.id))
          // Not again in this round: the next run tries it.
          return finished
        }
      }
    }
    // Done or failed, the uploaded original isn't needed any more.
    await storage.deleteObject(upload.key).catch(() => {})
    finished++
  }
}

/** Upload links never used, and files that failed: their rows and anything stored, after a day. */
async function forgetAbandoned({ db, storage, now = () => new Date() }: ProcessingOptions) {
  const before = new Date(now().getTime() - ABANDONED_MS)
  const old = await db
    .delete(catalogUploads)
    .where(and(inArray(catalogUploads.status, ['pending', 'failed', 'done']), lt(catalogUploads.updatedAt, before)))
    .returning({ key: catalogUploads.key, status: catalogUploads.status })
  for (const { key, status } of old) {
    if (status === 'pending') await storage.deleteObject(key).catch(() => {})
  }
}

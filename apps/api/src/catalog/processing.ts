import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CATALOG_IMAGE_RULES, CATALOG_UPLOAD_RULES, isRecipeType } from '@ekagram/contract'
import { and, eq, inArray, lt, or, sql } from 'drizzle-orm'
import { audit } from '../admin/audit'
import type { Db } from '../db/client'
import { catalogItems, catalogUploads } from '../db/schema'
import type { Storage } from '../storage/storage'
import { MediaError, NORMALIZED_AUDIO, SQUARE_IMAGE, type MediaTools } from './media'

type Upload = typeof catalogUploads.$inferSelect
type Item = typeof catalogItems.$inferSelect

/** A worker says it's still at it this often; one silent for LEASE_MS has stopped (a crash, a deploy)
 *  and its upload is taken again. */
const HEARTBEAT_MS = 60_000
const LEASE_MS = 5 * 60_000
/** Tries before an upload that keeps failing for the server's reasons (not the file's) is given up. */
export const MAX_ATTEMPTS = 3
/** An upload link nobody used, or a failed upload: forgotten after a day. */
const ABANDONED_MS = 24 * 60 * 60_000
/** A replaced file stays this long: past every download link given out (10 minutes) and every catalog
 *  cached with its version (5 minutes). */
const RETIRED_FILE_MS = 60 * 60_000

export interface ProcessingOptions {
  db: Db
  storage: Storage
  media: MediaTools
  now?: () => Date
  onError?: (err: unknown, uploadId: string) => void
  /** Stops after the current upload's next step (shutting down); that upload is left for later. */
  signal?: AbortSignal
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

/** A sound's preview: its first 20 seconds (or all of a shorter one), fading out over the last 2. */
const PREVIEW = { seconds: 20, fadeSeconds: 2 }

/** A sound's picture, checked and cropped to the square the apps show; or a MediaError saying why it
 *  can't be one. */
async function prepareImage(input: string, dir: string, media: MediaTools, signal?: AbortSignal): Promise<string> {
  const rules = CATALOG_IMAGE_RULES
  const probe = await media.probe(input, signal)
  if (probe.kind !== 'image') throw new MediaError('This isn’t a PNG, JPEG or WebP image.')
  if (probe.width < rules.minWidth || probe.height < rules.minHeight) {
    throw new MediaError(
      `The image is ${probe.width}×${probe.height}; a picture needs at least ${rules.minWidth}×${rules.minHeight}.`
    )
  }
  if (probe.width > rules.maxWidth || probe.height > rules.maxHeight) {
    throw new MediaError(
      `The image is ${probe.width}×${probe.height}; a picture can be at most ${rules.maxWidth}×${rules.maxHeight}.`
    )
  }
  const output = join(dir, `square.${SQUARE_IMAGE.extension}`)
  await media.squareImage(input, output, rules.size, signal)
  return output
}

/** The file's details as the item will have them, or a MediaError saying why it can't be its file. */
async function prepare(
  item: Item,
  input: string,
  dir: string,
  media: MediaTools,
  signal?: AbortSignal
): Promise<{ file: string; mime: string; extension: string; durationMs: number | null }> {
  // Never queued for one (the upload route refuses it), but a synthesized item has no file.
  if (isRecipeType(item.type)) throw new MediaError('A synthesized item has no file.')
  const probe = await media.probe(input, signal)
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
  await media.normalizeAudio(input, output, signal)
  const normalized = await media.probe(output, signal)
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
    .set({
      status: 'processing',
      lockedAt: at,
      leaseId: randomUUID(),
      attempts: sql`${catalogUploads.attempts} + 1`,
      updatedAt: at
    })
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

/** Only while this worker still holds it: replaced or taken over meanwhile, it's no longer ours. */
const held = (upload: Upload) =>
  and(
    eq(catalogUploads.id, upload.id),
    eq(catalogUploads.status, 'processing'),
    eq(catalogUploads.leaseId, upload.leaseId!)
  )

/** Lets go of it: failed (for the admin to see why), or back in the queue (for the server's trouble). */
async function release(db: Db, upload: Upload, at: Date, outcome: { failed: string } | 'queued') {
  await db
    .update(catalogUploads)
    .set(
      outcome === 'queued'
        ? { status: 'queued', lockedAt: null, leaseId: null, updatedAt: at }
        : { status: 'failed', error: outcome.failed, lockedAt: null, leaseId: null, updatedAt: at }
    )
    .where(held(upload))
}

/** Stores a prepared file under a new key: an app with an older version cached never gets the new
 *  one by mistake. */
async function store(storage: Storage, item: Item, name: string, file: string, mime: string, extension: string) {
  const key = `catalog/${item.id}/${name}${randomUUID()}.${extension}`
  await storage.upload(key, file, mime)
  return key
}

/** One upload, start to finish: checked, prepared, stored, and made its item's file (or picture). */
async function processOne(upload: Upload, options: ProcessingOptions) {
  const { db, storage, signal } = options
  const [item] = await db.select().from(catalogItems).where(eq(catalogItems.id, upload.itemId))
  if (!item) return
  const dir = await mkdtemp(join(tmpdir(), 'ekagram-catalog-'))
  // Stored so far: removed again unless they became the item's.
  const keys: string[] = []
  try {
    const input = join(dir, 'upload')
    // As announced, and as checked on completion: an upload link used again since can't swap in
    // something else (or something huge).
    await storage.download(upload.key, input, { maxBytes: upload.sizeBytes })
    if ((await stat(input)).size !== upload.sizeBytes) {
      throw new MediaError('The file changed after it was uploaded. Upload it again.')
    }
    signal?.throwIfAborted()
    const applied =
      upload.kind === 'image'
        ? await applyImage(upload, item, input, dir, keys, options)
        : await applyFile(upload, item, input, dir, keys, options)
    if (applied) keys.length = 0
  } finally {
    for (const key of keys) await storage.deleteObject(key).catch(() => {})
    await rm(dir, { recursive: true, force: true })
  }
}

/** A sound's picture: cropped, stored, and made its picture (a new image version). */
async function applyImage(
  upload: Upload,
  item: Item,
  input: string,
  dir: string,
  keys: string[],
  { db, storage, media, now = () => new Date(), signal }: ProcessingOptions
) {
  // Its type changed since the upload was asked for (only a sound has a picture).
  if (!(CATALOG_IMAGE_RULES.types as readonly string[]).includes(item.type)) {
    throw new MediaError(`A ${item.type} doesn’t have a picture.`)
  }
  const file = await prepareImage(input, dir, media, signal)
  const checksum = await sha256(file)
  signal?.throwIfAborted()
  const key = await store(storage, item, 'image-', file, SQUARE_IMAGE.mime, SQUARE_IMAGE.extension)
  keys.push(key)
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(catalogItems).where(eq(catalogItems.id, item.id)).for('update')
    const at = now()
    const [mine] = await tx
      .update(catalogUploads)
      .set({
        status: 'done',
        error: null,
        lockedAt: null,
        leaseId: null,
        replacedKey: current?.imageKey,
        updatedAt: at
      })
      .where(held(upload))
      .returning()
    if (!current || !mine) return false
    const [updated] = await tx
      .update(catalogItems)
      .set({ imageKey: key, imageVersion: current.imageVersion + 1, imageChecksum: checksum, updatedAt: at })
      .where(eq(catalogItems.id, current.id))
      .returning()
    const picture = (row: Item) => ({ imageKey: row.imageKey, imageVersion: row.imageVersion })
    await audit(tx, upload.createdBy, 'catalog.image', `catalog:${current.id}`, picture(current), picture(updated!))
    return true
  })
}

/** The item's own file: checked, prepared (a sound gets its preview too), stored, and made its file. */
async function applyFile(
  upload: Upload,
  item: Item,
  input: string,
  dir: string,
  keys: string[],
  { db, storage, media, now = () => new Date(), signal }: ProcessingOptions
) {
  const prepared = await prepare(item, input, dir, media, signal)
  const { size } = await stat(prepared.file)
  const checksum = await sha256(prepared.file)
  signal?.throwIfAborted()
  // A sound's preview, from the file as the apps will play it.
  let preview: string | null = null
  if (item.type === 'sound') {
    preview = join(dir, `preview.${NORMALIZED_AUDIO.extension}`)
    // A shorter sound is previewed whole, still fading out at its end.
    const length = prepared.durationMs === null ? PREVIEW.seconds : prepared.durationMs / 1000
    const clip = { seconds: Math.min(PREVIEW.seconds, length), fadeSeconds: PREVIEW.fadeSeconds }
    await media.previewClip(prepared.file, preview, clip, signal)
    signal?.throwIfAborted()
  }
  const finalKey = await store(storage, item, '', prepared.file, prepared.mime, prepared.extension)
  keys.push(finalKey)
  let previewKey: string | null = null
  if (preview) {
    previewKey = await store(storage, item, 'preview-', preview, NORMALIZED_AUDIO.mime, NORMALIZED_AUDIO.extension)
    keys.push(previewKey)
  }

  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(catalogItems).where(eq(catalogItems.id, item.id)).for('update')
    const at = now()
    // Still ours (not replaced by a newer upload, not taken over by another worker), and the item
    // still there: this file becomes its file, and the ones it replaces are noted for removal later.
    const [mine] = await tx
      .update(catalogUploads)
      .set({
        status: 'done',
        error: null,
        lockedAt: null,
        leaseId: null,
        replacedKey: current?.assetKey,
        replacedPreviewKey: current?.previewKey,
        updatedAt: at
      })
      .where(held(upload))
      .returning()
    if (!current || !mine) return false
    const [updated] = await tx
      .update(catalogItems)
      .set({
        assetKey: finalKey,
        previewKey,
        mime: prepared.mime,
        sizeBytes: size,
        durationMs: prepared.durationMs,
        checksum,
        version: current.version + 1,
        updatedAt: at
      })
      .where(eq(catalogItems.id, current.id))
      .returning()
    const file = (row: Item) => ({
      assetKey: row.assetKey,
      version: row.version,
      mime: row.mime,
      sizeBytes: row.sizeBytes,
      durationMs: row.durationMs
    })
    await audit(tx, upload.createdBy, 'catalog.file', `catalog:${current.id}`, file(current), file(updated!))
    return true
  })
}

/**
 * Processes catalog uploads (#155) until none are waiting: each one checked for what it really is
 * (ffprobe), audio brought to a steady loudness (a sound also gets a short preview), a sound's picture
 * cropped to a square, then stored as its item's new file or picture (a new version).
 * Every instance may run it: an upload is claimed first, its worker says it's still at it every
 * minute, and one whose worker went silent is taken again. Returns how many it finished.
 */
export async function processCatalogUploads(options: ProcessingOptions): Promise<number> {
  const { db, storage, now = () => new Date(), onError, signal } = options
  await forgetOld(options)
  let finished = 0
  while (!signal?.aborted) {
    const upload = await claim(db, now())
    if (!upload) break
    // Taken back from stopped workers once too often: something about it stops them.
    if (upload.attempts > MAX_ATTEMPTS) {
      await release(db, upload, now(), { failed: 'The server couldn’t process this file. Try uploading it again.' })
      await storage.deleteObject(upload.key).catch(() => {})
      continue
    }
    const heartbeat = setInterval(() => {
      void db
        .update(catalogUploads)
        .set({ lockedAt: now() })
        .where(held(upload))
        .catch(() => {})
    }, HEARTBEAT_MS)
    heartbeat.unref()
    try {
      await processOne(upload, options)
      // Done (or no longer ours): the uploaded original isn't needed.
      await storage.deleteObject(upload.key).catch(() => {})
      finished++
    } catch (err) {
      if (err instanceof MediaError) {
        await release(db, upload, now(), { failed: err.message })
        await storage.deleteObject(upload.key).catch(() => {})
        finished++
      } else if (signal?.aborted) {
        // Shutting down: someone (this server after a restart, or another) takes it from the queue.
        await release(db, upload, now(), 'queued')
      } else {
        onError?.(err, upload.id)
        // The server's trouble, not the file's: tried again on the next run, a few times.
        if (upload.attempts >= MAX_ATTEMPTS) {
          await release(db, upload, now(), { failed: 'The server couldn’t process this file. Try uploading it again.' })
          await storage.deleteObject(upload.key).catch(() => {})
        } else {
          await release(db, upload, now(), 'queued')
        }
        break
      }
    } finally {
      clearInterval(heartbeat)
    }
  }
  return finished
}

/** Upload links never used and failed uploads after a day, and the files replaced by done ones after
 *  an hour: their rows go, and whatever they left in storage. */
async function forgetOld({ db, storage, now = () => new Date() }: ProcessingOptions) {
  const at = now().getTime()
  const old = await db
    .delete(catalogUploads)
    .where(
      or(
        and(
          inArray(catalogUploads.status, ['pending', 'failed']),
          lt(catalogUploads.updatedAt, new Date(at - ABANDONED_MS))
        ),
        and(eq(catalogUploads.status, 'done'), lt(catalogUploads.updatedAt, new Date(at - RETIRED_FILE_MS)))
      )
    )
    .returning({
      key: catalogUploads.key,
      status: catalogUploads.status,
      replacedKey: catalogUploads.replacedKey,
      replacedPreviewKey: catalogUploads.replacedPreviewKey
    })
  for (const { key, status, replacedKey, replacedPreviewKey } of old) {
    if (status !== 'done') await storage.deleteObject(key).catch(() => {})
    if (replacedKey) await storage.deleteObject(replacedKey).catch(() => {})
    if (replacedPreviewKey) await storage.deleteObject(replacedPreviewKey).catch(() => {})
  }
}

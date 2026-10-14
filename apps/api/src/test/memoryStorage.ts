import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { MediaError, type MediaTools, type Probe } from '../catalog/media'
import type { Storage } from '../storage/storage'

/** Object storage in memory, for tests: links are fake (memory://), the objects real. */
export function createMemoryStorage() {
  const objects = new Map<string, { body: Buffer; contentType: string | null }>()
  const storage: Storage & {
    objects: typeof objects
    /** As a browser's presigned PUT would: the file arrives. */
    put(key: string, body: Buffer | string, contentType: string | null): void
  } = {
    objects,
    put(key, body, contentType) {
      objects.set(key, { body: Buffer.from(body), contentType })
    },
    downloadUrl: async (key, { expiresIn }) => `memory://download/${key}?expires=${expiresIn}`,
    uploadUrl: async (key, { expiresIn, contentType }) =>
      `memory://upload/${key}?expires=${expiresIn}&type=${encodeURIComponent(contentType)}`,
    async head(key) {
      const object = objects.get(key)
      return object ? { sizeBytes: object.body.length, contentType: object.contentType } : null
    },
    async download(key, file, { maxBytes }) {
      const object = objects.get(key)
      if (!object) throw Object.assign(new Error('NoSuchKey'), { $metadata: { httpStatusCode: 404 } })
      await writeFile(file, object.body.subarray(0, maxBytes + 1))
    },
    async upload(key, file, contentType) {
      objects.set(key, { body: await readFile(file), contentType })
    },
    async deleteObject(key) {
      objects.delete(key)
    },
    ensureBucket: async () => false
  }
  return storage
}

/** A test "file" that says what ffprobe would find in it. */
export const fakeMedia = (probe: Probe) => JSON.stringify(probe)

/**
 * ffmpeg and ffprobe stand-ins: a file's content (fakeMedia) says what it is; anything else is
 * "other". Normalizing copies the file, marked as normalized.
 */
export function createFakeMediaTools(): MediaTools & { normalized: string[] } {
  const normalized: string[] = []
  return {
    normalized,
    async probe(file) {
      try {
        const probe = JSON.parse(await readFile(file, 'utf8')) as Probe
        return probe && typeof probe === 'object' && 'kind' in probe ? probe : { kind: 'other' }
      } catch {
        return { kind: 'other' }
      }
    },
    async normalizeAudio(input, output) {
      await copyFile(input, output)
      normalized.push(output)
    },
    async squareImage(input, output, size) {
      const probe = JSON.parse(await readFile(input, 'utf8').catch(() => 'null')) as Probe | null
      if (probe?.kind !== 'image') throw new MediaError('This image couldn’t be read. Try saving it again.')
      await writeFile(output, JSON.stringify({ kind: 'image', format: 'webp', width: size, height: size }))
    },
    async previewClip(input, output, { seconds }) {
      await writeFile(
        output,
        JSON.stringify({ kind: 'audio', durationMs: seconds * 1000, from: await readFile(input, 'utf8') })
      )
    }
  }
}

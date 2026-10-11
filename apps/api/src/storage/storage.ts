import { createReadStream, createWriteStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import type { StorageConfig } from '../config'

/** How long a download link works: long enough to start it on a slow connection, short enough that a
 *  shared link soon stops working. */
export const DOWNLOAD_LINK_SECONDS = 10 * 60
/** How long an upload link works: a large file on a slow connection. */
export const UPLOAD_LINK_SECONDS = 30 * 60

export interface StoredObject {
  sizeBytes: number
  contentType: string | null
}

export interface Storage {
  /** A link that downloads the object for `expiresIn` seconds, with no credentials needed. */
  downloadUrl(key: string, options: { expiresIn: number; contentType?: string }): Promise<string>
  /** A link that uploads (PUT) the object for `expiresIn` seconds, with this Content-Type only. */
  uploadUrl(key: string, options: { expiresIn: number; contentType: string }): Promise<string>
  /** The object's size and type; null if there's none. */
  head(key: string): Promise<StoredObject | null>
  /** Writes the object to a local file: at most `maxBytes` + 1 bytes, so a file that grew after it
   *  was checked can't fill the disk (the extra byte shows it did). */
  download(key: string, file: string, options: { maxBytes: number }): Promise<void>
  /** Stores a local file as the object. */
  upload(key: string, file: string, contentType: string): Promise<void>
  /** Removes an object (no error if it's already gone). */
  deleteObject(key: string): Promise<void>
  /** Creates the bucket if it isn't there (local development: storage:setup); true if it was made. */
  ensureBucket(): Promise<boolean>
}

const statusOf = (err: unknown) => (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode

/**
 * Object storage (#154) for catalog files: any S3-compatible service (Cloudflare R2 in production, the
 * dev stack's SeaweedFS locally). Clients never get credentials, only short-lived presigned links.
 */
export function createStorage(config: StorageConfig): Storage {
  const clientFor = (endpoint: string) =>
    new S3Client({
      endpoint,
      region: config.region,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      // bucket/key in the path: R2 and SeaweedFS both take it, and it needs no wildcard DNS locally.
      forcePathStyle: true,
      // Checksums only where S3 requires them: the SDK's default adds x-amz-checksum-mode to download
      // links and checksum headers to uploads, which S3-compatible services (R2 among them) don't all
      // accept.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED'
    })
  // Links are signed for the address apps use (signing makes no request, so this one is never called).
  const links = clientFor(config.publicEndpoint)
  const client = clientFor(config.endpoint)
  const Bucket = config.bucket
  return {
    downloadUrl: (key, { expiresIn, contentType }) =>
      getSignedUrl(links, new GetObjectCommand({ Bucket, Key: key, ResponseContentType: contentType }), {
        expiresIn
      }),
    uploadUrl: (key, { expiresIn, contentType }) =>
      getSignedUrl(links, new PutObjectCommand({ Bucket, Key: key, ContentType: contentType }), {
        expiresIn,
        // Signed, so the upload must say this type (the presigner leaves it unsigned otherwise).
        signableHeaders: new Set(['content-type'])
      }),
    async head(key) {
      try {
        const out = await client.send(new HeadObjectCommand({ Bucket, Key: key }))
        return { sizeBytes: out.ContentLength ?? 0, contentType: out.ContentType ?? null }
      } catch (err) {
        if (statusOf(err) === 404) return null
        throw err
      }
    },
    async download(key, file, { maxBytes }) {
      const out = await client.send(new GetObjectCommand({ Bucket, Key: key, Range: `bytes=0-${maxBytes}` }))
      await pipeline(out.Body as Readable, createWriteStream(file))
    },
    async upload(key, file, contentType) {
      const { size } = await stat(file)
      await client.send(
        new PutObjectCommand({
          Bucket,
          Key: key,
          Body: createReadStream(file),
          ContentLength: size,
          ContentType: contentType
        })
      )
    },
    async deleteObject(key) {
      await client.send(new DeleteObjectCommand({ Bucket, Key: key }))
    },
    async ensureBucket() {
      try {
        await client.send(new HeadBucketCommand({ Bucket }))
        return false
      } catch (err) {
        if (statusOf(err) !== 404) throw err
      }
      await client.send(new CreateBucketCommand({ Bucket }))
      return true
    }
  }
}

import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  S3Client
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import type { StorageConfig } from '../config'

/** How long a download link works: long enough to start it on a slow connection, short enough that a
 *  shared link soon stops working. */
export const DOWNLOAD_LINK_SECONDS = 10 * 60

export interface Storage {
  /** A link that downloads the object for `expiresIn` seconds, with no credentials needed. */
  downloadUrl(key: string, options: { expiresIn: number; contentType?: string }): Promise<string>
  /** Removes an object (no error if it's already gone). */
  deleteObject(key: string): Promise<void>
  /** Creates the bucket if it isn't there (local development: storage:setup); true if it was made. */
  ensureBucket(): Promise<boolean>
}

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
  return {
    async deleteObject(key) {
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }))
    },
    async ensureBucket() {
      try {
        await client.send(new HeadBucketCommand({ Bucket: config.bucket }))
        return false
      } catch (err) {
        if ((err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 404) throw err
      }
      await client.send(new CreateBucketCommand({ Bucket: config.bucket }))
      return true
    },
    downloadUrl: (key, { expiresIn, contentType }) =>
      getSignedUrl(links, new GetObjectCommand({ Bucket: config.bucket, Key: key, ResponseContentType: contentType }), {
        expiresIn
      })
  }
}

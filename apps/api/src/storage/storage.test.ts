import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createStorage, type Storage } from './storage'

// A tiny S3 stand-in (path-style: /bucket/key): enough of the protocol to see what the client sends.
const buckets = new Set<string>()
const objects = new Map<string, { body: Buffer; type: string | null }>()
const requests: { method: string; path: string; range?: string }[] = []
const read = (req: IncomingMessage) =>
  new Promise<Buffer>((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
  })
const server = createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://s3')
  const [, bucket, ...rest] = decodeURIComponent(url.pathname).split('/')
  const key = rest.join('/')
  const body = await read(req)
  requests.push({ method: req.method!, path: url.pathname, range: req.headers.range })
  if (!key) {
    if (req.method === 'HEAD') return void res.writeHead(buckets.has(bucket!) ? 200 : 404).end()
    if (req.method === 'PUT') {
      buckets.add(bucket!)
      return void res.writeHead(200).end()
    }
  }
  const object = objects.get(key)
  if (req.method === 'PUT') {
    objects.set(key, { body, type: req.headers['content-type'] ?? null })
    return void res.writeHead(200, { etag: '"x"' }).end()
  }
  if (req.method === 'DELETE') {
    objects.delete(key)
    return void res.writeHead(204).end()
  }
  if (!object)
    return void res
      .writeHead(404, { 'content-type': 'application/xml' })
      .end(req.method === 'HEAD' ? undefined : '<Error><Code>NoSuchKey</Code></Error>')
  if (req.method === 'HEAD') {
    return void res.writeHead(200, { 'content-length': object.body.length, 'content-type': object.type ?? '' }).end()
  }
  const range = /^bytes=0-(\d+)$/.exec(req.headers.range ?? '')
  const sent = range ? object.body.subarray(0, Number(range[1]) + 1) : object.body
  void res.writeHead(range ? 206 : 200, { 'content-length': sent.length, 'content-type': object.type ?? '' }).end(sent)
})

let storage: Storage
const dir = mkdtempSync(join(tmpdir(), 'ekagram-storage-'))

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  storage = createStorage({
    endpoint: `http://127.0.0.1:${port}`,
    publicEndpoint: 'https://files.example.com',
    region: 'auto',
    bucket: 'catalog',
    accessKeyId: 'id',
    secretAccessKey: 'secret'
  })
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  objects.clear()
  requests.length = 0
})

describe('object storage (#154, #155)', () => {
  it('creates the bucket only when it isn’t there', async () => {
    expect(await storage.ensureBucket()).toBe(true)
    expect(await storage.ensureBucket()).toBe(false)
    expect(requests.map((r) => r.method)).toEqual(['HEAD', 'PUT', 'HEAD'])
  })

  it('stores, reads back, measures and removes a file', async () => {
    const file = join(dir, 'in.mp3')
    writeFileSync(file, 'x'.repeat(1000))
    await storage.upload('catalog/a/1.mp3', file, 'audio/mpeg')
    expect(objects.get('catalog/a/1.mp3')).toMatchObject({ type: 'audio/mpeg' })
    expect(await storage.head('catalog/a/1.mp3')).toEqual({ sizeBytes: 1000, contentType: 'audio/mpeg' })
    expect(await storage.head('catalog/missing')).toBeNull()

    const out = join(dir, 'out.mp3')
    await storage.download('catalog/a/1.mp3', out, { maxBytes: 1000 })
    expect(readFileSync(out, 'utf8')).toBe('x'.repeat(1000))
    // Never more than asked for (and one byte, to show there was more).
    await storage.download('catalog/a/1.mp3', out, { maxBytes: 10 })
    expect(readFileSync(out)).toHaveLength(11)
    expect(requests.at(-1)?.range).toBe('bytes=0-10')

    await storage.deleteObject('catalog/a/1.mp3')
    expect(objects.size).toBe(0)
  })

  it('signs links for the address apps use, an upload link for one content type', async () => {
    const download = new URL(
      await storage.downloadUrl('catalog/a/1.mp3', { expiresIn: 600, contentType: 'audio/mpeg' })
    )
    expect(download.origin).toBe('https://files.example.com')
    expect(download.pathname).toBe('/catalog/catalog/a/1.mp3')
    expect(download.searchParams.get('response-content-type')).toBe('audio/mpeg')
    const upload = new URL(await storage.uploadUrl('uploads/a/u1', { expiresIn: 1800, contentType: 'audio/wav' }))
    expect(upload.searchParams.get('X-Amz-Expires')).toBe('1800')
    expect(upload.searchParams.get('X-Amz-SignedHeaders')).toContain('content-type')
    // Signing asks nothing of the storage service.
    expect(requests).toEqual([])
  })

  it('passes on what isn’t a missing file', async () => {
    const failing = createStorage({
      endpoint: 'http://127.0.0.1:1',
      publicEndpoint: 'http://127.0.0.1:1',
      region: 'auto',
      bucket: 'catalog',
      accessKeyId: 'id',
      secretAccessKey: 'secret'
    })
    await expect(failing.head('x')).rejects.toThrow()
    await expect(failing.ensureBucket()).rejects.toThrow()
  })
})

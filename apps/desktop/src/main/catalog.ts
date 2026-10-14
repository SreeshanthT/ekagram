import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  CATALOG_PARTS,
  catalogPart,
  readCatalog,
  type CatalogEntry,
  type CatalogFileResult,
  type CatalogPart
} from '@ekagram/contract/constants'

/** What the catalog needs from the rest of the app (injected, so it's testable without Electron). */
export interface CatalogDeps {
  /** Where the catalog and its files are kept: <userData>/catalog. */
  dir: string
  apiUrl: string
  /** The signed-in session's token, for a Pro item's link (null signed out). */
  token: () => string | null
  fetch?: typeof fetch
}

interface Kept {
  etag: string | null
  body: unknown
}

/** A Buffer's bytes as their own ArrayBuffer (what goes to the renderer). */
const bytesOf = (data: Uint8Array): ArrayBuffer => {
  const out = new ArrayBuffer(data.byteLength)
  new Uint8Array(out).set(data)
  return out
}

/** An item id that's safe in a file name (the API's are UUIDs). */
const SAFE_ID = /^[A-Za-z0-9-]{1,200}$/

/**
 * The content catalog on the desktop (#156), in the main process: the list from GET /catalog (asked
 * with its ETag, kept on disk for offline use), and each file fetched once through a short-lived link,
 * checked against its checksum, and kept on disk under its version; a sound's picture and preview the
 * same way. The renderer asks for a part by id only: which file that is, and whether it's intact, is
 * decided here.
 */
export function createCatalog({ dir, apiUrl, token, fetch: fetchImpl = fetch }: CatalogDeps) {
  const listFile = join(dir, 'catalog.json')
  const filesDir = join(dir, 'files')
  /** A part's copies are named `<prefix><version>`: the file as before pictures and previews, the
   *  others apart from it (so replacing one never removes another). */
  const prefixOf = (id: string, part: CatalogPart) => (part === 'file' ? `${id}-` : `${id}.${part}-`)

  const readKept = async (): Promise<Kept | null> => {
    try {
      return JSON.parse(await readFile(listFile, 'utf8')) as Kept
    } catch {
      return null
    }
  }
  /** Written whole or not at all: a crash mid-write leaves the old copy. */
  const writeAtomic = async (file: string, data: string | Uint8Array) => {
    await mkdir(join(file, '..'), { recursive: true })
    const partial = `${file}.partial`
    await writeFile(partial, data)
    await rename(partial, file)
  }

  const list = async (): Promise<CatalogEntry[] | null> => {
    const kept = await readKept()
    try {
      const res = await fetchImpl(`${apiUrl}/catalog`, {
        headers: kept?.etag ? { 'if-none-match': kept.etag } : {},
        signal: AbortSignal.timeout(15_000)
      })
      if (res.status === 304 && kept) return readCatalog(kept.body)
      if (!res.ok) return kept ? readCatalog(kept.body) : null
      const body: unknown = await res.json()
      const items = readCatalog(body)
      if (items) await writeAtomic(listFile, JSON.stringify({ etag: res.headers.get('etag'), body })).catch(() => {})
      return items
    } catch {
      // Offline: the copy kept, if any.
      return kept ? readCatalog(kept.body) : null
    }
  }

  const file = async (id: string, part: CatalogPart = 'file'): Promise<CatalogFileResult> => {
    if (!SAFE_ID.test(id) || !(CATALOG_PARTS as readonly string[]).includes(part)) return { ok: false, reason: 'stale' }
    const kept = await readKept()
    const item = (kept ? readCatalog(kept.body) : null)?.find((i) => i.id === id)
    const wanted = item ? catalogPart(item, part) : null
    if (!item || !wanted) return { ok: false, reason: 'stale' }
    const name = `${prefixOf(item.id, part)}${wanted.version}`
    const path = join(filesDir, name)
    try {
      const data = await readFile(path)
      return { ok: true, data: bytesOf(data), mime: wanted.mime }
    } catch {
      // Not kept yet: fetched below.
    }
    let link: Response
    try {
      const session = token()
      link = await fetchImpl(`${apiUrl}/catalog/${encodeURIComponent(item.id)}/${wanted.route}`, {
        headers: session ? { authorization: `Bearer ${session}` } : {},
        signal: AbortSignal.timeout(15_000)
      })
    } catch {
      return { ok: false, reason: 'offline' }
    }
    if (link.status === 401) return { ok: false, reason: 'sign_in' }
    if (link.status === 403) return { ok: false, reason: 'pro_required' }
    if (link.status === 404) return { ok: false, reason: 'stale' }
    if (!link.ok) return { ok: false, reason: 'unavailable' }
    let data: Buffer
    try {
      const { url } = (await link.json()) as { url: string }
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(120_000) })
      if (!res.ok) return { ok: false, reason: res.status === 404 || res.status === 403 ? 'stale' : 'unavailable' }
      data = Buffer.from(await res.arrayBuffer())
    } catch {
      return { ok: false, reason: 'offline' }
    }
    // Not the version the catalog listed (replaced since): the catalog is out of date.
    if (wanted.checksum && createHash('sha256').update(data).digest('hex') !== wanted.checksum) {
      return { ok: false, reason: 'stale' }
    }
    try {
      await writeAtomic(path, data)
      // This version replaces any older copy of the same part.
      const prefix = prefixOf(item.id, part)
      for (const other of await readdir(filesDir)) {
        if (other.startsWith(prefix) && other !== name) await rm(join(filesDir, other), { force: true })
      }
    } catch {
      // Not kept (a full disk, say): it plays now and is fetched again next time.
    }
    return { ok: true, data: bytesOf(data), mime: wanted.mime }
  }

  return { list, file }
}

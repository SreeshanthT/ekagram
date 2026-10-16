import {
  CATALOG_EXTENSION_MIMES,
  CATALOG_IMAGE_RULES,
  CATALOG_FILE_TYPES,
  CATALOG_UPLOAD_RULES,
  isRecipeType
} from '@ekagram/contract/constants'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { ApiError, api } from '../api'
import type { Answer } from '../apiTypes'

type CatalogType = (typeof CATALOG_FILE_TYPES)[number]
type AnyItem = Answer<'/admin/catalog'>['items'][number]
/** An item with a file: synthesized ones (#274) are tuned on the Soundscapes page. */
type Item = AnyItem & { type: CatalogType }
const hasFile = (item: AnyItem): item is Item => !isRecipeType(item.type)
interface Upload {
  uploadId: string
  url: string
  method: 'PUT'
  headers: Record<string, string>
  expiresAt: string
}

const TYPE_LABELS: Record<CatalogType, string> = { sound: 'Sounds', chime: 'Chimes', theme: 'Themes' }
const MB = 1024 * 1024
const megabytes = (bytes: number) =>
  bytes < MB ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${Math.round((bytes / MB) * 10) / 10} MB`
const duration = (ms: number) => {
  const seconds = Math.round(ms / 1000)
  return seconds >= 60 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : `${seconds} s`
}

/** A copy of a record without one key. */
const without = <T,>(record: Record<string, T>, key: string) => {
  const { [key]: _gone, ...rest } = record
  void _gone
  return rest
}

/** Sends a file to a presigned upload link, reporting progress (fetch can't report it for uploads). */
function put(upload: Upload, file: File, onProgress: (fraction: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open(upload.method, upload.url)
    for (const [name, value] of Object.entries(upload.headers)) xhr.setRequestHeader(name, value)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total)
    }
    xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new Error(`Storage answered ${xhr.status}`)))
    xhr.onerror = () => reject(new Error('The upload didn’t get through'))
    xhr.send(file)
  })
}

/** What the file picker offers: the types an item takes, and their extensions (for formats a browser
 *  doesn't name). */
const acceptFor = (type: CatalogType | 'image') => {
  const mimes: readonly string[] = type === 'image' ? CATALOG_IMAGE_RULES.mimes : CATALOG_UPLOAD_RULES[type].mimes
  const extensions = Object.entries(CATALOG_EXTENSION_MIMES)
    .filter(([, mime]) => mimes.includes(mime))
    .map(([extension]) => `.${extension}`)
  return [...mimes, ...extensions].join(',')
}

/** Sounds have a picture (shown in the apps' sound picker). */
const hasPicture = (type: CatalogType) => (CATALOG_IMAGE_RULES.types as readonly string[]).includes(type)
/** A key for an item's picture upload, beside its file's (the item id). */
const pictureKey = (id: string) => `${id}:image`

/** What's happening to a sound's picture, in words; null when there's nothing to say. */
function pictureState(item: Item, uploading: number | undefined) {
  if (uploading !== undefined) return `Uploading picture ${Math.round(uploading * 100)}%`
  const p = item.imageProcessing
  if (p?.status === 'pending') return 'Waiting for the picture'
  if (p?.status === 'queued' || p?.status === 'processing') return 'Preparing the picture'
  return null
}

/** What's happening to an item's file, in words. */
function fileState(item: Item, uploading: number | undefined) {
  if (uploading !== undefined) return `Uploading ${Math.round(uploading * 100)}%`
  const p = item.processing
  if (p?.status === 'pending') return 'Waiting for the file'
  if (p?.status === 'queued') return 'Queued for processing'
  if (p?.status === 'processing') return 'Processing'
  if (!item.hasAsset) return 'No file yet'
  const detail = [
    item.durationMs !== null ? duration(item.durationMs) : null,
    item.sizeBytes ? megabytes(item.sizeBytes) : null
  ]
  return `Version ${item.version} · ${detail.filter(Boolean).join(' · ')}`
}

/**
 * The content catalog (#154, #155): sounds, chimes and timer themes for the apps. Add an item, upload
 * its file (checked and, for audio, brought to a steady loudness), preview it, set Free or Pro and
 * its place in the list, then publish it. Apps see a change within a few minutes; every change asks
 * for a recent password and is in the audit log.
 */
export function Content() {
  const [items, setItems] = useState<Item[]>([])
  const [type, setType] = useState<CatalogType>('sound')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [uploading, setUploading] = useState<Record<string, number>>({})
  const [previews, setPreviews] = useState<Record<string, string>>({})
  /** Sounds' pictures, by `id@version`: loaded once each. */
  const [pictures, setPictures] = useState<Record<string, string>>({})
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState({ name: '', category: '', tier: 'free' as 'free' | 'pro' })
  const dragged = useRef<string | null>(null)

  const load = useCallback(async () => {
    try {
      setItems((await api.get<{ items: AnyItem[] }>('/admin/catalog')).items.filter(hasFile))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t load the catalog.')
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])
  // While a file or picture is on its way, its state is checked every few seconds.
  const working = items.some(
    (i) =>
      (i.processing && i.processing.status !== 'failed') || (i.imageProcessing && i.imageProcessing.status !== 'failed')
  )
  // Each sound's picture, as a short-lived link (loaded again when it's replaced).
  useEffect(() => {
    for (const item of items) {
      if (!item.image) continue
      const key = `${item.id}@${item.image.version}`
      if (pictures[key]) continue
      // Marked at once, so a reload of the list doesn't ask again while this one is on its way.
      setPictures((all) => ({ ...all, [key]: 'loading' }))
      api
        .get<{ url: string }>(`/admin/catalog/${item.id}/image`)
        .then(({ url }) => setPictures((all) => ({ ...all, [key]: url })))
        .catch(() => setPictures((all) => without(all, key)))
    }
  }, [items, pictures])
  useEffect(() => {
    if (!working) return
    const timer = setInterval(() => void load(), 3000)
    return () => clearInterval(timer)
  }, [working, load])

  const run = async (key: string, done: string | null, action: () => Promise<unknown>) => {
    setBusy(key)
    setError(null)
    setNotice(null)
    try {
      await action()
      if (done) setNotice(done)
      await load()
      return true
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'step_up_required')) {
        setError(err instanceof ApiError || err instanceof Error ? err.message : 'That didn’t work. Try again.')
      }
      return false
    } finally {
      setBusy(null)
    }
  }

  const save = (item: Item, change: Partial<{ name: string; category: string; tier: 'free' | 'pro' }>) =>
    run(item.id, 'Saved.', () =>
      api.send('PUT', `/admin/catalog/${item.id}`, {
        type: item.type,
        name: item.name,
        category: item.category,
        tier: item.tier,
        sortOrder: item.sortOrder,
        ...change
      })
    )

  const uploadFile = async (item: Item, file: File) => {
    const rules = CATALOG_UPLOAD_RULES[item.type]
    // Some browsers give no type for some formats (FLAC, say): then the extension says.
    const mime = file.type || CATALOG_EXTENSION_MIMES[file.name.split('.').pop()?.toLowerCase() ?? ''] || ''
    if (!(rules.mimes as readonly string[]).includes(mime)) {
      setError(
        item.type === 'theme'
          ? 'A theme is a PNG, JPEG or WebP image.'
          : `A ${item.type} is an audio file: MP3, Ogg, WAV, FLAC, M4A or WebM.`
      )
      return
    }
    if (file.size > rules.maxBytes) {
      setError(`That file is ${megabytes(file.size)}; a ${item.type} can be at most ${megabytes(rules.maxBytes)}.`)
      return
    }
    await run(item.id, 'Uploaded. It’s being checked and prepared; publish it once it’s ready.', async () => {
      const upload = await api.send<Upload>('POST', `/admin/catalog/${item.id}/uploads`, {
        mime,
        sizeBytes: file.size
      })
      setUploading((u) => ({ ...u, [item.id]: 0 }))
      try {
        await put(upload, file, (fraction) => setUploading((u) => ({ ...u, [item.id]: fraction })))
      } finally {
        setUploading((all) => without(all, item.id))
      }
      await api.send('POST', `/admin/catalog/${item.id}/uploads/${upload.uploadId}/complete`)
      setPreviews((all) => without(all, item.id))
    })
  }

  const uploadPicture = async (item: Item, file: File) => {
    const rules = CATALOG_IMAGE_RULES
    const mime = file.type || CATALOG_EXTENSION_MIMES[file.name.split('.').pop()?.toLowerCase() ?? ''] || ''
    if (!(rules.mimes as readonly string[]).includes(mime)) {
      setError('A picture is a PNG, JPEG or WebP image.')
      return
    }
    if (file.size > rules.maxBytes) {
      setError(`That image is ${megabytes(file.size)}; a picture can be at most ${megabytes(rules.maxBytes)}.`)
      return
    }
    const key = pictureKey(item.id)
    await run(
      item.id,
      'Picture uploaded. It’s being cropped to a square; apps get it within a few minutes.',
      async () => {
        const upload = await api.send<Upload>('POST', `/admin/catalog/${item.id}/uploads`, {
          mime,
          sizeBytes: file.size,
          kind: 'image'
        })
        setUploading((u) => ({ ...u, [key]: 0 }))
        try {
          await put(upload, file, (fraction) => setUploading((u) => ({ ...u, [key]: fraction })))
        } finally {
          setUploading((all) => without(all, key))
        }
        await api.send('POST', `/admin/catalog/${item.id}/uploads/${upload.uploadId}/complete`)
      }
    )
  }

  const preview = async (item: Item) => {
    try {
      const { url } = await api.get<{ url: string }>(`/admin/catalog/${item.id}/file`)
      setPreviews((p) => ({ ...p, [item.id]: url }))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t load the file.')
    }
  }

  const shown = items.filter((i) => i.type === type)
  const reorder = (targetId: string) => {
    const from = dragged.current
    dragged.current = null
    if (!from || from === targetId) return
    const ids = shown.map((i) => i.id).filter((id) => id !== from)
    ids.splice(ids.indexOf(targetId), 0, from)
    // Shown in the new order at once; the server's order follows.
    const order = new Map(ids.map((id, i) => [id, i]))
    setItems((all) => [...all].sort((a, b) => (order.get(a.id) ?? -1) - (order.get(b.id) ?? -1)))
    // Not saved (no password given, say): back to the order the server has.
    void run('order', null, () => api.send('PUT', '/admin/catalog/order', { ids })).then((ok) => {
      if (!ok) void load()
    })
  }

  const rules = CATALOG_UPLOAD_RULES[type]
  return (
    <section>
      <div className="admin-row">
        <h1 className="admin-grow">Content</h1>
        {!adding && (
          <button className="admin-btn admin-btn-primary" onClick={() => setAdding(true)}>
            Add a {type}
          </button>
        )}
      </div>
      <p className="admin-muted">
        Sounds, chimes and timer themes for the apps. Upload an item’s file (audio is brought to a steady loudness),
        listen to or look at it, then publish it. Drag rows to set the order apps list them in. Apps see changes within
        a few minutes. Every change asks for your password (at most every 10 minutes) and is in the{' '}
        <Link to="/audit">audit log</Link>.
      </p>
      <div className="admin-segmented" role="tablist">
        {CATALOG_FILE_TYPES.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={type === t}
            className={type === t ? 'active' : ''}
            onClick={() => {
              setType(t)
              setAdding(false)
            }}
          >
            {TYPE_LABELS[t]} ({items.filter((i) => i.type === t).length})
          </button>
        ))}
      </div>
      <p className="admin-muted">
        {type === 'theme'
          ? `PNG, JPEG or WebP, at least ${CATALOG_UPLOAD_RULES.theme.minWidth}×${CATALOG_UPLOAD_RULES.theme.minHeight}, up to ${megabytes(rules.maxBytes)}.`
          : `Audio (MP3, Ogg, WAV, FLAC, M4A or WebM), ${duration(CATALOG_UPLOAD_RULES[type].minDurationMs)} to ${duration(CATALOG_UPLOAD_RULES[type].maxDurationMs)}, up to ${megabytes(rules.maxBytes)}; stored as MP3.`}
        {hasPicture(type) &&
          ` Each sound can have a picture for the apps’ sound picker: PNG, JPEG or WebP, at least ${CATALOG_IMAGE_RULES.minWidth}×${CATALOG_IMAGE_RULES.minHeight}, up to ${megabytes(CATALOG_IMAGE_RULES.maxBytes)}; cropped to a square from its middle.`}
      </p>
      {notice && (
        <p className="admin-notice" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="admin-error" role="alert">
          {error}
        </p>
      )}

      {adding && (
        <form
          className="admin-editor"
          onSubmit={(e) => {
            e.preventDefault()
            void run('new', `Added. Now upload its file.`, () =>
              api.send('POST', '/admin/catalog', {
                type,
                name: draft.name.trim(),
                category: draft.category.trim(),
                tier: draft.tier,
                sortOrder: (shown.at(-1)?.sortOrder ?? 0) + 10
              })
            ).then((ok) => {
              if (ok) {
                setAdding(false)
                setDraft({ name: '', category: '', tier: 'free' })
              }
            })
          }}
        >
          <h2>New {type}</h2>
          <label className="admin-field">
            Name
            <input
              required
              maxLength={80}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <label className="admin-field">
            Category
            <input
              required
              maxLength={40}
              placeholder="Nature, Café, Bells…"
              value={draft.category}
              onChange={(e) => setDraft({ ...draft, category: e.target.value })}
            />
          </label>
          <label className="admin-field">
            Who gets it
            <select value={draft.tier} onChange={(e) => setDraft({ ...draft, tier: e.target.value as 'free' | 'pro' })}>
              <option value="free">Everyone (Free)</option>
              <option value="pro">Pro</option>
            </select>
          </label>
          <div className="admin-actions-start">
            <button className="admin-btn admin-btn-primary" disabled={busy === 'new'}>
              Add
            </button>
            <button type="button" className="admin-btn" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <table className="admin-table admin-catalog">
        <thead>
          <tr>
            <th aria-label="Order" />
            <th>Item</th>
            <th>File</th>
            <th>Who</th>
            <th>State</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {shown.length === 0 && (
            <tr>
              <td colSpan={6} className="admin-muted">
                No {TYPE_LABELS[type].toLowerCase()} yet.
              </td>
            </tr>
          )}
          {shown.map((item) => {
            const failed = item.processing?.status === 'failed' ? item.processing.error : null
            const pictureFailed = item.imageProcessing?.status === 'failed' ? item.imageProcessing.error : null
            const picture = item.image ? pictures[`${item.id}@${item.image.version}`] : undefined
            const pictureNow = pictureState(item, uploading[pictureKey(item.id)])
            return (
              <tr
                key={item.id}
                draggable
                onDragStart={() => (dragged.current = item.id)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => reorder(item.id)}
              >
                <td className="admin-drag" title="Drag to reorder" aria-hidden="true">
                  ⋮⋮
                </td>
                <td>
                  <div className="admin-inline">
                    {hasPicture(item.type) &&
                      (picture && picture !== 'loading' ? (
                        <img className="admin-avatar" src={picture} alt="" />
                      ) : (
                        <span className="admin-avatar admin-avatar-empty" title="No picture yet" aria-hidden="true" />
                      ))}
                    <div>
                      <strong>{item.name}</strong>
                      <div className="admin-muted">{item.category}</div>
                    </div>
                  </div>
                </td>
                <td>
                  <div>{fileState(item, uploading[item.id])}</div>
                  {failed && <div className="admin-error">{failed}</div>}
                  {pictureNow && <div>{pictureNow}</div>}
                  {pictureFailed && <div className="admin-error">Picture: {pictureFailed}</div>}
                  {previews[item.id] &&
                    (item.type === 'theme' ? (
                      <img className="admin-thumb" src={previews[item.id]} alt={`${item.name} preview`} />
                    ) : (
                      <audio controls src={previews[item.id]} preload="none" />
                    ))}
                </td>
                <td>
                  <button
                    className="admin-btn"
                    disabled={busy === item.id}
                    title="Change who gets it"
                    onClick={() => void save(item, { tier: item.tier === 'pro' ? 'free' : 'pro' })}
                  >
                    {item.tier === 'pro' ? 'Pro' : 'Free'}
                  </button>
                </td>
                <td>{item.published ? 'Published' : 'Draft'}</td>
                <td>
                  <div className="admin-inline admin-wrap">
                    <label className={`admin-btn${busy === item.id ? ' admin-disabled' : ''}`}>
                      {item.hasAsset ? 'Replace file' : 'Upload file'}
                      <input
                        type="file"
                        hidden
                        accept={acceptFor(item.type)}
                        disabled={busy === item.id}
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          e.target.value = ''
                          if (file) void uploadFile(item, file)
                        }}
                      />
                    </label>
                    {hasPicture(item.type) && (
                      <label className={`admin-btn${busy === item.id ? ' admin-disabled' : ''}`}>
                        {item.image ? 'Replace picture' : 'Upload picture'}
                        <input
                          type="file"
                          hidden
                          accept={acceptFor('image')}
                          disabled={busy === item.id}
                          onChange={(e) => {
                            const file = e.target.files?.[0]
                            e.target.value = ''
                            if (file) void uploadPicture(item, file)
                          }}
                        />
                      </label>
                    )}
                    {item.hasAsset && (
                      <button className="admin-btn" onClick={() => void preview(item)}>
                        {item.type === 'theme' ? 'View' : 'Listen'}
                      </button>
                    )}
                    <button
                      className={`admin-btn${item.published ? '' : ' admin-btn-primary'}`}
                      disabled={busy === item.id || (!item.published && !item.hasAsset)}
                      title={!item.hasAsset ? 'Upload its file first' : undefined}
                      onClick={() =>
                        void run(
                          item.id,
                          item.published ? 'Unpublished.' : 'Published. Apps get it within a few minutes.',
                          () => api.send('PUT', `/admin/catalog/${item.id}/published`, { published: !item.published })
                        )
                      }
                    >
                      {item.published ? 'Unpublish' : 'Publish'}
                    </button>
                    <button
                      className="admin-btn"
                      disabled={busy === item.id}
                      onClick={() => {
                        const name = window.prompt('Name', item.name)?.trim()
                        if (!name) return
                        const category = window.prompt('Category', item.category)?.trim()
                        if (!category) return
                        void save(item, { name, category })
                      }}
                    >
                      Rename
                    </button>
                    {!item.published && (
                      <button
                        className="admin-btn admin-btn-danger"
                        disabled={busy === item.id}
                        onClick={() => {
                          if (!window.confirm(`Delete “${item.name}” and its files?`)) return
                          void run(item.id, 'Deleted.', () => api.send('DELETE', `/admin/catalog/${item.id}`))
                        }}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </section>
  )
}

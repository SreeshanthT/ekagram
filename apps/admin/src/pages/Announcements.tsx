import { ANNOUNCEMENT_PLANS, ANNOUNCEMENT_PLATFORMS } from '@ekagram/contract/constants'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { ApiError, api } from '../api'
import type { Answer } from '../apiTypes'

type Item = Answer<'/admin/announcements'>['announcements'][number]
type Platform = (typeof ANNOUNCEMENT_PLATFORMS)[number]
type Plan = (typeof ANNOUNCEMENT_PLANS)[number]

interface Draft {
  title: string
  body: string
  kind: 'banner' | 'modal'
  platforms: Platform[]
  plans: Plan[]
  /** As a datetime-local input holds it: local time, no zone. */
  startsAt: string
  endsAt: string
  published: boolean
}

const pad = (n: number) => String(n).padStart(2, '0')
/** An instant as a datetime-local input shows it, in this browser's time zone. */
const toLocal = (iso: string) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const toIso = (local: string) => new Date(local).toISOString()

const EMPTY = (): Draft => ({
  title: '',
  body: '',
  kind: 'banner',
  platforms: [],
  plans: [],
  startsAt: toLocal(new Date().toISOString()),
  endsAt: '',
  published: false
})
const fromItem = (a: Item): Draft => ({
  title: a.title,
  body: a.body,
  kind: a.kind,
  platforms: a.platforms,
  plans: a.plans,
  startsAt: toLocal(a.startsAt),
  endsAt: a.endsAt ? toLocal(a.endsAt) : '',
  published: a.published
})

const toggle = <T,>(list: T[], value: T) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value])
const audience = (a: { platforms: string[]; plans: string[] }) =>
  `${a.platforms.length ? a.platforms.join(', ') : 'All apps'} · ${a.plans.length ? a.plans.join(', ') : 'All plans'}`

/** Live, scheduled, ended or a draft: what someone opening an app would see now. */
const stateOf = (a: Item, now = Date.now()) => {
  if (!a.published) return 'Draft'
  if (Date.parse(a.startsAt) > now) return 'Scheduled'
  if (a.endsAt && Date.parse(a.endsAt) <= now) return 'Ended'
  return 'Live'
}

/**
 * Announcements (#160): news and maintenance notices, shown in the apps as a banner or a pop-up to the
 * apps and plans chosen, between two dates. Apps pick a change up within 10 minutes; each change asks
 * for a recent password and is in the audit log.
 */
export function Announcements() {
  const [items, setItems] = useState<Item[]>([])
  const [editing, setEditing] = useState<{ id: string | null; draft: Draft } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setItems((await api.get<{ announcements: Item[] }>('/admin/announcements')).announcements)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t load the announcements.')
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  const run = async (done: string, action: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await action()
      setNotice(done)
      await load()
      return true
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'step_up_required')) {
        setError(err instanceof ApiError ? err.message : 'That didn’t work. Try again.')
      }
      return false
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    if (!editing) return
    const { id, draft } = editing
    const body = {
      ...draft,
      title: draft.title.trim(),
      body: draft.body.trim(),
      startsAt: toIso(draft.startsAt),
      endsAt: draft.endsAt ? toIso(draft.endsAt) : null
    }
    const ok = await run(id ? 'Saved. Apps pick it up within 10 minutes.' : 'Created.', () =>
      id ? api.send('PUT', `/admin/announcements/${id}`, body) : api.send('POST', '/admin/announcements', body)
    )
    if (ok) setEditing(null)
  }

  const remove = (a: Item) => {
    if (!window.confirm(`Delete “${a.title}”? Apps stop showing it within 10 minutes.`)) return
    void run('Deleted.', () => api.send('DELETE', `/admin/announcements/${a.id}`))
  }

  const draft = editing?.draft
  const change = (patch: Partial<Draft>) => setEditing((e) => (e ? { ...e, draft: { ...e.draft, ...patch } } : e))
  const endBeforeStart = !!draft?.endsAt && !!draft.startsAt && Date.parse(draft.endsAt) <= Date.parse(draft.startsAt)

  return (
    <section>
      <div className="admin-row">
        <h1 className="admin-grow">Announcements</h1>
        {!editing && (
          <button className="admin-btn admin-btn-primary" onClick={() => setEditing({ id: null, draft: EMPTY() })}>
            New announcement
          </button>
        )}
      </div>
      <p className="admin-muted">
        News and maintenance notices in the apps. Apps pick a change up within 10 minutes, and each person can dismiss
        one (it stays dismissed on that device). Every change asks for your password (at most every 10 minutes) and is
        in the <Link to="/audit">audit log</Link>.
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

      {editing && draft && (
        <form
          className="admin-editor"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <h2>{editing.id ? 'Edit announcement' : 'New announcement'}</h2>
          <label className="admin-field">
            Title
            <input required maxLength={120} value={draft.title} onChange={(e) => change({ title: e.target.value })} />
          </label>
          <label className="admin-field">
            Message
            <textarea
              required
              maxLength={2000}
              rows={4}
              value={draft.body}
              onChange={(e) => change({ body: e.target.value })}
            />
          </label>
          <fieldset className="admin-fieldset">
            <legend>Shown as</legend>
            {(['banner', 'modal'] as const).map((kind) => (
              <label key={kind}>
                <input type="radio" name="kind" checked={draft.kind === kind} onChange={() => change({ kind })} />
                {kind === 'banner' ? 'A banner at the top' : 'A pop-up'}
              </label>
            ))}
          </fieldset>
          <fieldset className="admin-fieldset">
            <legend>Apps (none ticked: all)</legend>
            {ANNOUNCEMENT_PLATFORMS.map((p) => (
              <label key={p}>
                <input
                  type="checkbox"
                  checked={draft.platforms.includes(p)}
                  onChange={() => change({ platforms: toggle(draft.platforms, p) })}
                />
                {p}
              </label>
            ))}
          </fieldset>
          <fieldset className="admin-fieldset">
            <legend>Plans (none ticked: all; signed out counts as free)</legend>
            {ANNOUNCEMENT_PLANS.map((p) => (
              <label key={p}>
                <input
                  type="checkbox"
                  checked={draft.plans.includes(p)}
                  onChange={() => change({ plans: toggle(draft.plans, p) })}
                />
                {p}
              </label>
            ))}
          </fieldset>
          <div className="admin-filters">
            <label className="admin-field">
              From
              <input
                type="datetime-local"
                required
                value={draft.startsAt}
                onChange={(e) => change({ startsAt: e.target.value })}
              />
            </label>
            <label className="admin-field">
              Until (empty: until unpublished)
              <input type="datetime-local" value={draft.endsAt} onChange={(e) => change({ endsAt: e.target.value })} />
            </label>
          </div>
          {endBeforeStart && (
            <p className="admin-error" role="alert">
              It has to end after it starts.
            </p>
          )}
          <label>
            <input
              type="checkbox"
              checked={draft.published}
              onChange={(e) => change({ published: e.target.checked })}
            />{' '}
            Published (shown from the start date)
          </label>

          <h3>Preview</h3>
          <div className={`admin-preview admin-preview-${draft.kind}`} aria-label="Preview">
            <strong>{draft.title || 'Title'}</strong>
            <span>{draft.body || 'Message'}</span>
            {draft.kind === 'modal' && <span className="admin-preview-ok">OK</span>}
          </div>

          <div className="admin-actions-start">
            <button className="admin-btn admin-btn-primary" disabled={busy || endBeforeStart}>
              {editing.id ? 'Save' : 'Create'}
            </button>
            <button type="button" className="admin-btn" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <table className="admin-table">
        <thead>
          <tr>
            <th>Announcement</th>
            <th>Who</th>
            <th>When</th>
            <th>State</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {items.length === 0 && (
            <tr>
              <td colSpan={5} className="admin-muted">
                None yet.
              </td>
            </tr>
          )}
          {items.map((a) => (
            <tr key={a.id}>
              <td>
                <strong>{a.title}</strong>
                <div className="admin-muted">{a.kind === 'banner' ? 'Banner' : 'Pop-up'}</div>
              </td>
              <td>{audience(a)}</td>
              <td className="admin-muted">
                {new Date(a.startsAt).toLocaleString()}
                {' – '}
                {a.endsAt ? new Date(a.endsAt).toLocaleString() : 'no end'}
              </td>
              <td>{stateOf(a)}</td>
              <td>
                <div className="admin-inline">
                  <button
                    className="admin-btn"
                    disabled={busy || !!editing}
                    title={editing ? 'Save or cancel the one open first' : undefined}
                    onClick={() => {
                      setNotice(null)
                      setEditing({ id: a.id, draft: fromItem(a) })
                    }}
                  >
                    Edit
                  </button>
                  <button className="admin-btn admin-btn-danger" disabled={busy} onClick={() => remove(a)}>
                    Delete
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

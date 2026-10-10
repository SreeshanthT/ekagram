import { useCallback, useEffect, useState } from 'react'
import { ApiError, api } from '../api'

interface Entry {
  id: number
  at: string
  actor: { id: string; email: string } | null
  action: string
  target: string
  subjectUserId: string | null
  before: unknown
  after: unknown
}

/** Every area's actions start with one of these (e.g. "user.suspend"). */
const AREAS = ['admin.', 'user.', 'plan.', 'config.', 'announcement.', 'catalog.']

/** The audit log (#161): every admin action, newest first. Read-only: entries can't be changed. */
export function AuditLog() {
  const [area, setArea] = useState('')
  const [subject, setSubject] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [entries, setEntries] = useState<Entry[]>([])
  const [cursor, setCursor] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const query = useCallback(
    (before?: number) => {
      const params = new URLSearchParams({ limit: '50' })
      if (area) params.set('action', area)
      if (subject.trim()) params.set('subject', subject.trim())
      if (from) params.set('from', from)
      if (to) params.set('to', to)
      if (before) params.set('before', String(before))
      return `/admin/audit?${params}`
    },
    [area, subject, from, to]
  )

  const load = useCallback(
    async (more: boolean) => {
      setLoading(true)
      setError(null)
      try {
        const page = await api.get<{ entries: Entry[]; nextCursor: number | null }>(
          query(more ? (cursor ?? undefined) : undefined)
        )
        setEntries((prev) => (more ? [...prev, ...page.entries] : page.entries))
        setCursor(page.nextCursor)
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Couldn’t load the audit log.')
      } finally {
        setLoading(false)
      }
    },
    [query, cursor]
  )

  // A fresh first page whenever the filters change.
  useEffect(() => {
    void load(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [area, subject, from, to])

  return (
    <section>
      <h1>Audit log</h1>
      <p className="admin-muted">Every admin action, with what it changed. Entries can’t be edited or deleted.</p>
      <div className="admin-filters">
        <label className="admin-field">
          <span>Area</span>
          <select value={area} onChange={(e) => setArea(e.target.value)}>
            <option value="">All</option>
            {AREAS.map((a) => (
              <option key={a} value={a}>
                {a.slice(0, -1)}
              </option>
            ))}
          </select>
        </label>
        <label className="admin-field">
          <span>About account (id)</span>
          <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Any" />
        </label>
        <label className="admin-field">
          <span>From</span>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="admin-field">
          <span>To</span>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      {error && (
        <p className="admin-error" role="alert">
          {error}
        </p>
      )}
      <table className="admin-table">
        <thead>
          <tr>
            <th>When</th>
            <th>Admin</th>
            <th>Action</th>
            <th>Target</th>
            <th>Change</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.id}>
              <td>{new Date(e.at).toLocaleString()}</td>
              <td>{e.actor?.email ?? <span className="admin-muted">(account erased)</span>}</td>
              <td>
                <code>{e.action}</code>
              </td>
              <td>
                <code>{e.target}</code>
              </td>
              <td>
                {e.before === null && e.after === null ? (
                  <span className="admin-muted">—</span>
                ) : (
                  <details>
                    <summary>Show</summary>
                    <div className="admin-diff">
                      <div>
                        <strong>Before</strong>
                        <pre>{JSON.stringify(e.before, null, 2)}</pre>
                      </div>
                      <div>
                        <strong>After</strong>
                        <pre>{JSON.stringify(e.after, null, 2)}</pre>
                      </div>
                    </div>
                  </details>
                )}
              </td>
            </tr>
          ))}
          {!loading && entries.length === 0 && (
            <tr>
              <td colSpan={5} className="admin-muted">
                Nothing matches.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {cursor !== null && (
        <button className="admin-btn" onClick={() => void load(true)} disabled={loading}>
          Load more
        </button>
      )}
    </section>
  )
}

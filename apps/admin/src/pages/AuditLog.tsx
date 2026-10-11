import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { ApiError, api } from '../api'
import type { Answer } from '../apiTypes'

type Entry = Answer<'/admin/audit'>['entries'][number]

/** The areas actions are written under (e.g. "entitlement.grant"): each area adds its own as it's built. */
const AREAS = [
  { prefix: 'admin.', label: 'Admin sign-in (step-up)' },
  { prefix: 'user.', label: 'Accounts (suspend, sign-out, erasure)' },
  { prefix: 'config.', label: 'Remote config' },
  { prefix: 'announcement.', label: 'Announcements' },
  { prefix: 'catalog.', label: 'Content catalog (items, files, order)' },
  { prefix: 'entitlement.', label: 'Pro grants' },
  { prefix: 'limit.', label: 'Limit overrides' }
]

/** The audit log (#161): every admin action, newest first. Read-only: entries can't be changed. */
export function AuditLog() {
  const [area, setArea] = useState('')
  // From a link (an account's page): its entries.
  const [params] = useSearchParams()
  const [subject, setSubject] = useState(() => params.get('subject') ?? '')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  // The account box asks once typing pauses, not on every keystroke.
  const [subjectQuery, setSubjectQuery] = useState(() => (params.get('subject') ?? '').trim())
  useEffect(() => {
    const timer = setTimeout(() => setSubjectQuery(subject.trim()), 300)
    return () => clearTimeout(timer)
  }, [subject])
  const [entries, setEntries] = useState<Entry[]>([])
  /** The latest request: an older one's answer, arriving later, is dropped. */
  const latest = useRef(0)
  const [cursor, setCursor] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const query = useCallback(
    (before?: number) => {
      const params = new URLSearchParams({ limit: '50' })
      if (area) params.set('action', area)
      if (subjectQuery) params.set('subject', subjectQuery)
      if (from) params.set('from', from)
      if (to) params.set('to', to)
      if (before) params.set('before', String(before))
      return `/admin/audit?${params}`
    },
    [area, subjectQuery, from, to]
  )

  const load = useCallback(
    async (more: boolean) => {
      const id = ++latest.current
      setLoading(true)
      setError(null)
      try {
        const page = await api.get<{ entries: Entry[]; nextCursor: number | null }>(
          query(more ? (cursor ?? undefined) : undefined)
        )
        if (id !== latest.current) return
        setEntries((prev) => (more ? [...prev, ...page.entries] : page.entries))
        setCursor(page.nextCursor)
      } catch (err) {
        if (id === latest.current) setError(err instanceof ApiError ? err.message : 'Couldn’t load the audit log.')
      } finally {
        if (id === latest.current) setLoading(false)
      }
    },
    [query, cursor]
  )

  // A fresh first page whenever the filters change.
  useEffect(() => {
    void load(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [area, subjectQuery, from, to])

  return (
    <section>
      <h1>Audit log</h1>
      <p className="admin-muted">
        Every admin action, with what it changed. Entries can’t be edited or deleted. Times are yours; date filters are
        UTC days.
      </p>
      <div className="admin-filters">
        <label className="admin-field">
          <span>Area</span>
          <select value={area} onChange={(e) => setArea(e.target.value)}>
            <option value="">All</option>
            {AREAS.map((a) => (
              <option key={a.prefix} value={a.prefix}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
        <label className="admin-field">
          <span>About account (id)</span>
          <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Any" />
        </label>
        <label className="admin-field">
          <span>From (UTC)</span>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="admin-field">
          <span>To (UTC)</span>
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
              <td>
                {e.actor?.email ??
                  // No admin: done from the command line (admin:grant), or by an admin since erased.
                  ((e.after as { by?: unknown } | null)?.by === 'command line' ? (
                    <span className="admin-muted">System (command line)</span>
                  ) : (
                    <span className="admin-muted">(account erased)</span>
                  ))}
              </td>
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

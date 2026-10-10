import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { ApiError, api } from '../api'

interface UserSummary {
  id: string
  email: string
  name: string
  role: string
  suspended: boolean
  plan: string
  createdAt: string
}

/** Finding an account (#157): by email, name or id, newest first. */
export function Users() {
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  const [list, setList] = useState<UserSummary[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const latest = useRef(0)

  useEffect(() => {
    const timer = setTimeout(() => setQuery(q.trim()), 300)
    return () => clearTimeout(timer)
  }, [q])

  const load = useCallback(
    async (before?: string) => {
      const id = ++latest.current
      setError(null)
      const params = new URLSearchParams({ limit: '25' })
      if (query) params.set('q', query)
      if (before) params.set('before', before)
      try {
        const page = await api.get<{ users: UserSummary[]; nextCursor: string | null }>(`/admin/users?${params}`)
        if (id !== latest.current) return
        setList((prev) => (before ? [...prev, ...page.users] : page.users))
        setCursor(page.nextCursor)
      } catch (err) {
        if (id === latest.current) setError(err instanceof ApiError ? err.message : 'Couldn’t load accounts.')
      }
    },
    [query]
  )

  useEffect(() => {
    void load()
  }, [load])

  return (
    <section>
      <h1>Users</h1>
      <div className="admin-filters">
        <label className="admin-field admin-grow">
          <span>Search</span>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Email, name or account id" />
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
            <th>Account</th>
            <th>Plan</th>
            <th>Status</th>
            <th>Joined</th>
          </tr>
        </thead>
        <tbody>
          {list.map((u) => (
            <tr key={u.id}>
              <td>
                <Link to={`/users/${encodeURIComponent(u.id)}`}>{u.email}</Link>
                <div className="admin-muted">
                  {u.name}
                  {u.role === 'admin' && ' · admin'}
                </div>
              </td>
              <td>{u.plan}</td>
              <td>{u.suspended ? <span className="admin-badge-warn">Suspended</span> : 'Active'}</td>
              <td>{new Date(u.createdAt).toLocaleDateString()}</td>
            </tr>
          ))}
          {list.length === 0 && !error && (
            <tr>
              <td colSpan={4} className="admin-muted">
                No accounts match.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {cursor && (
        <button className="admin-btn" onClick={() => void load(cursor)}>
          Load more
        </button>
      )}
    </section>
  )
}

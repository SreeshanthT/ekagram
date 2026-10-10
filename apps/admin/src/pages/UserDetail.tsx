import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import { ApiError, api } from '../api'

interface UserDetail {
  id: string
  email: string
  name: string
  role: string
  suspended: boolean
  suspendReason: string | null
  plan: string
  createdAt: string
  emailVerified: boolean
  deletionScheduledFor: string | null
  activeDaysLast30: number
  lastActiveDay: string | null
  entitlements: {
    plan: string
    source: string | null
    periodEnd: string | null
    limits: Record<string, number | boolean | null>
    usage: Record<string, number>
    overLimit: string[]
  }
  signIns: {
    id: string
    userAgent: string | null
    createdAt: string
    lastActiveAt: string
    lastSyncedAt: string | null
  }[]
  recentAudit: { id: number; at: string; action: string; actorId: string | null }[]
}

/** One account, and what an admin can do about it (#157). Every action asks for a recent password. */
export function UserDetail() {
  const { id = '' } = useParams()
  const [user, setUser] = useState<UserDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setError(null)
    try {
      setUser(await api.get<UserDetail>(`/admin/users/${encodeURIComponent(id)}`))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t load the account.')
    }
  }, [id])
  useEffect(() => {
    void load()
  }, [load])

  /** Runs an action, then shows the account as it is now. */
  const act = async (done: string, run: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await run()
      setNotice(done)
      await load()
    } catch (err) {
      // A cancelled password prompt isn't an error worth shouting about.
      if (!(err instanceof ApiError && err.code === 'step_up_required')) {
        setError(err instanceof ApiError ? err.message : 'That didn’t work. Try again.')
      }
    } finally {
      setBusy(false)
    }
  }

  if (error && !user) {
    return (
      <section>
        <p className="admin-error" role="alert">
          {error}
        </p>
        <Link to="/users">Back to users</Link>
      </section>
    )
  }
  if (!user) return <p className="admin-muted">Loading…</p>

  const path = `/admin/users/${encodeURIComponent(user.id)}`
  const isAdmin = user.role === 'admin'
  const e = user.entitlements
  return (
    <section>
      <p>
        <Link to="/users">← Users</Link>
      </p>
      <h1>{user.email}</h1>
      <p className="admin-muted">
        {user.name} · joined {new Date(user.createdAt).toLocaleDateString()} ·{' '}
        {user.emailVerified ? 'email verified' : 'email not verified'} · <code>{user.id}</code>
      </p>
      {user.suspended && (
        <p className="admin-badge-warn">Suspended{user.suspendReason ? `: ${user.suspendReason}` : ''}</p>
      )}
      {user.deletionScheduledFor && (
        <p className="admin-badge-warn">
          To be erased on {new Date(user.deletionScheduledFor).toLocaleDateString()} (the person can still cancel)
        </p>
      )}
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

      <div className="admin-tiles">
        <div className="admin-tile">
          <span className="admin-muted">Plan</span>
          <strong>{e.plan}</strong>
          <small className="admin-muted">
            {e.source ?? 'no subscription'}
            {e.periodEnd ? ` · until ${new Date(e.periodEnd).toLocaleDateString()}` : ''}
          </small>
        </div>
        <div className="admin-tile">
          <span className="admin-muted">Active days (30)</span>
          <strong>{user.activeDaysLast30}</strong>
          <small className="admin-muted">last {user.lastActiveDay ?? 'never'}</small>
        </div>
        <div className="admin-tile">
          <span className="admin-muted">Signed in on</span>
          <strong>{user.signIns.length}</strong>
          <small className="admin-muted">devices and browsers</small>
        </div>
      </div>

      <h2>Usage against the plan</h2>
      <table className="admin-table">
        <tbody>
          {Object.entries(e.usage).map(([key, used]) => (
            <tr key={key}>
              <td>
                <code>{key}</code>
              </td>
              <td>
                {used} of {e.limits[key] === null ? 'unlimited' : String(e.limits[key])}
                {e.overLimit.includes(key) && <span className="admin-badge-warn"> over</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Actions</h2>
      {isAdmin ? (
        <p className="admin-muted">This is an admin account: it can’t be suspended or erased from here.</p>
      ) : (
        <div className="admin-actions admin-actions-start">
          {user.suspended ? (
            <button
              className="admin-btn"
              disabled={busy}
              onClick={() => act('Restored.', () => api.send('POST', `${path}/restore`))}
            >
              Restore
            </button>
          ) : (
            <button
              className="admin-btn"
              disabled={busy}
              onClick={() => {
                const reason = window.prompt('Why is this account being suspended? (kept in the audit log)')
                if (reason?.trim())
                  void act('Suspended, and signed out everywhere.', () =>
                    api.send('POST', `${path}/suspend`, { reason })
                  )
              }}
            >
              Suspend
            </button>
          )}
          <button
            className="admin-btn"
            disabled={busy || user.signIns.length === 0}
            onClick={() => act('Signed out everywhere.', () => api.send('POST', `${path}/sign-out`))}
          >
            Sign out everywhere
          </button>
          {e.source === 'comp' ? (
            <button
              className="admin-btn"
              disabled={busy}
              onClick={() => act('Pro removed.', () => api.send('DELETE', `${path}/entitlement`))}
            >
              Remove complimentary Pro
            </button>
          ) : (
            e.plan !== 'pro' && (
              <button
                className="admin-btn"
                disabled={busy}
                onClick={() => {
                  const until = window.prompt('Complimentary Pro until (YYYY-MM-DD), or leave empty for no end date')
                  if (until === null) return
                  const periodEnd = until.trim() ? new Date(`${until.trim()}T23:59:59Z`).toISOString() : null
                  void act('Pro granted.', () => api.send('PUT', `${path}/entitlement`, { plan: 'pro', periodEnd }))
                }}
              >
                Grant complimentary Pro
              </button>
            )
          )}
          {!user.deletionScheduledFor && (
            <button
              className="admin-btn admin-btn-danger"
              disabled={busy}
              onClick={() => {
                const typed = window.prompt(`Type the account’s email to schedule its erasure:\n${user.email}`)
                if (typed?.trim().toLowerCase() === user.email.toLowerCase()) {
                  void act('Erasure scheduled.', () => api.send('POST', `${path}/deletion`))
                }
              }}
            >
              Schedule erasure (GDPR)
            </button>
          )}
        </div>
      )}

      <h2>Sign-ins</h2>
      <table className="admin-table">
        <thead>
          <tr>
            <th>Device</th>
            <th>Signed in</th>
            <th>Last active</th>
            <th>Last synced</th>
          </tr>
        </thead>
        <tbody>
          {user.signIns.map((s) => (
            <tr key={s.id}>
              <td>{s.userAgent ?? 'Unknown'}</td>
              <td>{new Date(s.createdAt).toLocaleString()}</td>
              <td>{new Date(s.lastActiveAt).toLocaleString()}</td>
              <td>{s.lastSyncedAt ? new Date(s.lastSyncedAt).toLocaleString() : '—'}</td>
            </tr>
          ))}
          {user.signIns.length === 0 && (
            <tr>
              <td colSpan={4} className="admin-muted">
                Not signed in anywhere.
              </td>
            </tr>
          )}
        </tbody>
      </table>

      <h2>Recent admin actions</h2>
      <ul className="admin-list">
        {user.recentAudit.map((a) => (
          <li key={a.id}>
            {new Date(a.at).toLocaleString()} · <code>{a.action}</code>
          </li>
        ))}
        {user.recentAudit.length === 0 && <li className="admin-muted">None.</li>}
      </ul>
      <Link to={`/audit?subject=${encodeURIComponent(user.id)}`}>All of this account’s entries in the audit log</Link>
    </section>
  )
}

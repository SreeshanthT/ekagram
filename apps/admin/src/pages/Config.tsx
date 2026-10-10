import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { ApiError, api } from '../api'
import type { Answer } from '../apiTypes'

type Entry = Answer<'/admin/config'>['entries'][number]

/**
 * Remote config (#159): what changes without a release. Apps pick a change up within 5 minutes; each
 * change asks for a recent password and is in the audit log.
 */
export function Config() {
  const [entries, setEntries] = useState<Entry[]>([])
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  /** Reads the keys. A version field shows the stored value only where it isn't being edited: the one
   *  just saved, or (`all`) every one, at first. */
  const load = useCallback(async (fresh: string | 'all' = 'all') => {
    try {
      const { entries: next } = await api.get<{ entries: Entry[] }>('/admin/config')
      setEntries(next)
      setDrafts((prev) => {
        const out = { ...prev }
        for (const e of next) {
          if (e.kind === 'version' && (fresh === 'all' || fresh === e.key || out[e.key] === undefined)) {
            out[e.key] = String(e.value)
          }
        }
        return out
      })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t load the config.')
    }
  }, [])
  useEffect(() => {
    void load('all')
  }, [load])

  const change = async (key: string, done: string, run: () => Promise<unknown>) => {
    setBusy(key)
    setError(null)
    setNotice(null)
    try {
      await run()
      setNotice(done)
      await load(key)
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'step_up_required')) {
        setError(err instanceof ApiError ? err.message : 'That didn’t work. Try again.')
      }
    } finally {
      setBusy(null)
    }
  }
  const put = (key: string, value: boolean | string) =>
    change(key, `${key} is now ${String(value)}. Apps pick it up within 5 minutes.`, () =>
      api.send('PUT', `/admin/config/${key}`, { value })
    )

  return (
    <section>
      <h1>Config</h1>
      <p className="admin-muted">
        What changes without a release. Apps pick a change up within 5 minutes. Every change asks for your password (at
        most every 10 minutes) and is in the <Link to="/audit">audit log</Link>.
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
      <table className="admin-table">
        <thead>
          <tr>
            <th>Setting</th>
            <th>Value</th>
            <th>Default</th>
            <th>Last change</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.key}>
              <td>
                <code>{e.key}</code>
                <div className="admin-muted">{e.description}</div>
              </td>
              <td>
                {e.kind === 'flag' ? (
                  <button
                    className={`admin-btn${e.value ? ' admin-btn-primary' : ''}`}
                    aria-pressed={e.value === true}
                    disabled={busy === e.key}
                    onClick={() => void put(e.key, !e.value)}
                  >
                    {e.value ? 'On' : 'Off'}
                  </button>
                ) : (
                  <form
                    className="admin-inline"
                    onSubmit={(ev) => {
                      ev.preventDefault()
                      void put(e.key, (drafts[e.key] ?? '').trim())
                    }}
                  >
                    <input
                      aria-label={e.key}
                      value={drafts[e.key] ?? ''}
                      onChange={(ev) => setDrafts((d) => ({ ...d, [e.key]: ev.target.value }))}
                      pattern="\d+\.\d+\.\d+"
                      placeholder="1.4.0"
                      size={9}
                    />
                    <button
                      className="admin-btn"
                      disabled={busy === e.key || (drafts[e.key] ?? '').trim() === String(e.value)}
                    >
                      Save
                    </button>
                  </form>
                )}
              </td>
              <td>
                <code>{String(e.default)}</code>
              </td>
              <td className="admin-muted">
                {e.changed && e.updatedAt
                  ? `${new Date(e.updatedAt).toLocaleString()}${e.updatedBy ? ` · ${e.updatedBy}` : ''}`
                  : 'Default'}
              </td>
              <td>
                {e.changed && (
                  <button
                    className="admin-btn"
                    disabled={busy === e.key}
                    onClick={() =>
                      void change(e.key, `${e.key} is back to its default.`, () =>
                        api.send('DELETE', `/admin/config/${e.key}`)
                      )
                    }
                  >
                    Reset
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

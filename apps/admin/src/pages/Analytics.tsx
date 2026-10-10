import { useEffect, useState } from 'react'
import { ApiError, api } from '../api'

interface Day {
  day: string
  activeUsers: number
  signUps: number
  focusSessions: number
  focusMinutes: number
  aiRequests: number
  aiCostMicros: number
}

interface Analytics {
  from: string
  to: string
  days: Day[]
  totals: {
    activeUsers: number
    monthlyActiveUsers: number
    signUps: number
    focusSessions: number
    focusMinutes: number
    aiRequests: number
    aiCostMicros: number
    proAccounts: Record<string, number>
  }
}

const RANGES = [7, 30, 90]
const isoDay = (date: Date) => date.toISOString().slice(0, 10)
const usd = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`

/** How Ekagram is used (#161): counts by day, never anything about one person. */
export function Analytics() {
  const [days, setDays] = useState(30)
  const [data, setData] = useState<Analytics | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    const to = new Date()
    const from = new Date(to.getTime() - (days - 1) * 86_400_000)
    setError(null)
    // The previous range's figures go: they'd read as the new range's.
    setData(null)
    api
      .get<Analytics>(`/admin/analytics?from=${isoDay(from)}&to=${isoDay(to)}`)
      .then((next) => current && setData(next))
      .catch((err) => current && setError(err instanceof ApiError ? err.message : 'Couldn’t load analytics.'))
    return () => {
      current = false
    }
  }, [days])

  const t = data?.totals
  const pro = t ? Object.entries(t.proAccounts) : []
  return (
    <section>
      <div className="admin-row">
        <div>
          <h1>Analytics</h1>
          <p className="admin-muted">Counts by UTC day, never anything about one person.</p>
        </div>
        <div className="admin-segmented" role="group" aria-label="Range">
          {RANGES.map((n) => (
            <button key={n} className={n === days ? 'active' : ''} onClick={() => setDays(n)}>
              {n} days
            </button>
          ))}
        </div>
      </div>
      {error && (
        <p className="admin-error" role="alert">
          {error}
        </p>
      )}
      {t && data && (
        <>
          <div className="admin-tiles">
            <Tile label="Active accounts" value={t.activeUsers} />
            <Tile label="Monthly active" value={t.monthlyActiveUsers} hint="30 days to today" />
            <Tile label="Sign-ups" value={t.signUps} />
            <Tile label="Focus minutes" value={t.focusMinutes} hint={`${t.focusSessions} sessions`} />
            <Tile label="AI requests" value={t.aiRequests} hint={`${usd(t.aiCostMicros)} cost`} />
            <Tile
              label="On Pro now"
              value={pro.reduce((sum, [, n]) => sum + n, 0)}
              hint={pro.map(([source, n]) => `${source} ${n}`).join(' · ') || 'none'}
            />
          </div>
          <Chart title="Active accounts by day" days={data.days} value={(d) => d.activeUsers} />
          <Chart title="Focus minutes by day" days={data.days} value={(d) => d.focusMinutes} />
        </>
      )}
    </section>
  )
}

function Tile({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="admin-tile">
      <span className="admin-muted">{label}</span>
      <strong>{value.toLocaleString()}</strong>
      {hint && <small className="admin-muted">{hint}</small>}
    </div>
  )
}

function Chart({ title, days, value }: { title: string; days: Day[]; value: (d: Day) => number }) {
  const max = Math.max(1, ...days.map(value))
  return (
    <figure className="admin-chart">
      <figcaption>{title}</figcaption>
      <div className="admin-chart-bars">
        {days.map((d) => (
          <div
            key={d.day}
            className="admin-chart-bar"
            style={{ height: `${(value(d) / max) * 100}%` }}
            title={`${d.day}: ${value(d).toLocaleString()}`}
          />
        ))}
      </div>
    </figure>
  )
}

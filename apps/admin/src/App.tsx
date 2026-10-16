import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { NavLink, Route, Routes } from 'react-router'
import { loadSession, signOut, type Admin, type Session } from './session'
import { SetPassword } from './SetPassword'
import { SignIn } from './SignIn'
import { StepUpDialog } from './StepUpDialog'
import { Analytics } from './pages/Analytics'
import { Announcements } from './pages/Announcements'
import { AuditLog } from './pages/AuditLog'
import { Config } from './pages/Config'
import { Content } from './pages/Content'
import { Soundscapes } from './pages/Soundscapes'
import { UserDetail } from './pages/UserDetail'
import { Users } from './pages/Users'

/** The dashboard's sections (ADR 0009): each one's page, or the issue that builds it. */
const SECTIONS: { path: string; label: string; issue: number; page?: ReactNode }[] = [
  { path: '/users', label: 'Users', issue: 157, page: <Users /> },
  { path: '/content', label: 'Content', issue: 155, page: <Content /> },
  { path: '/soundscapes', label: 'Soundscapes', issue: 274, page: <Soundscapes /> },
  { path: '/config', label: 'Config', issue: 159, page: <Config /> },
  { path: '/announcements', label: 'Announcements', issue: 160, page: <Announcements /> },
  { path: '/audit', label: 'Audit log', issue: 161, page: <AuditLog /> },
  { path: '/analytics', label: 'Analytics', issue: 161, page: <Analytics /> }
]

export function App() {
  const [session, setSession] = useState<Session | 'loading' | 'unreachable'>('loading')
  const refresh = useCallback(() => {
    loadSession()
      .then(async (next) => {
        // Signed in, but not an admin: nothing here is theirs, so the session goes.
        if (next.kind === 'not_admin') await signOut()
        setSession(next)
      })
      .catch(() => setSession('unreachable'))
  }, [])
  useEffect(refresh, [refresh])
  // An emailed link to choose a password lands here, signed in or not.
  const [settingPassword, setSettingPassword] = useState(() => window.location.pathname === '/reset-password')

  if (settingPassword) {
    return (
      <SetPassword
        onDone={() => {
          setSettingPassword(false)
          refresh()
        }}
      />
    )
  }
  if (session === 'loading') return <main className="admin-center admin-muted">Loading…</main>
  if (session === 'unreachable') {
    return (
      <main className="admin-center">
        <div className="admin-card">
          <p>Can’t reach the Ekagram API.</p>
          <button className="admin-btn" onClick={refresh}>
            Try again
          </button>
        </div>
      </main>
    )
  }
  if (session.kind !== 'admin') {
    return (
      <SignIn
        notice={session.kind === 'not_admin' ? 'That account isn’t an admin. You’ve been signed out.' : undefined}
        onSignedIn={refresh}
      />
    )
  }
  return <Dashboard admin={session.admin} onSignedOut={refresh} />
}

function Dashboard({ admin, onSignedOut }: { admin: Admin; onSignedOut: () => void }) {
  const [stepUpUntil, setStepUpUntil] = useState(admin.stepUpUntil)
  return (
    <div className="admin-shell">
      <nav className="admin-nav" aria-label="Sections">
        <NavLink to="/" end className="admin-brand">
          Ekagram Admin
        </NavLink>
        {SECTIONS.map((s) => (
          <NavLink key={s.path} to={s.path} className="admin-nav-item">
            {s.label}
          </NavLink>
        ))}
        <div className="admin-nav-foot">
          <span className="admin-muted">{admin.email}</span>
          <button
            className="admin-btn"
            onClick={async () => {
              await signOut()
              onSignedOut()
            }}
          >
            Sign out
          </button>
        </div>
      </nav>
      <main className="admin-main">
        <Routes>
          <Route path="/" element={<Overview admin={admin} stepUpUntil={stepUpUntil} />} />
          <Route path="/users/:id" element={<UserDetail />} />
          {SECTIONS.map((s) => (
            <Route key={s.path} path={s.path} element={s.page ?? <NotYet label={s.label} issue={s.issue} />} />
          ))}
          <Route path="*" element={<NotYet label="This page" />} />
        </Routes>
      </main>
      <StepUpDialog email={admin.email} onConfirmed={setStepUpUntil} />
    </div>
  )
}

function Overview({ admin, stepUpUntil }: { admin: Admin; stepUpUntil: string | null }) {
  const [now, setNow] = useState(() => Date.now())
  const ends = stepUpUntil ? Date.parse(stepUpUntil) : 0
  useEffect(() => {
    if (ends <= Date.now()) return
    const timer = setTimeout(() => setNow(Date.now()), ends - Date.now() + 50)
    return () => clearTimeout(timer)
  }, [ends])
  const confirmed = stepUpUntil !== null && ends > now
  return (
    <section>
      <h1>Hello, {admin.name || admin.email}</h1>
      <p className="admin-muted">
        Every change you make here is written to the audit log. Sensitive ones ask for your password first, at most
        every 10 minutes.
      </p>
      <p>
        {confirmed
          ? `Password confirmed until ${new Date(stepUpUntil).toLocaleTimeString()}.`
          : 'Password not confirmed yet: you’ll be asked when a change needs it.'}
      </p>
    </section>
  )
}

function NotYet({ label, issue }: { label: string; issue?: number }) {
  return (
    <section>
      <h1>{label}</h1>
      <p className="admin-muted">{issue ? `Coming with #${issue}.` : 'Not found.'}</p>
    </section>
  )
}

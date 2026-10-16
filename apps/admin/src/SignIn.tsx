import { useState } from 'react'
import { requestPasswordLink, signIn } from './session'

/** The admin dashboard's sign-in: an Ekagram account with the admin role. */
export function SignIn({ notice, onSignedIn }: { notice?: string; onSignedIn: () => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** Asking for a link to choose a password instead (forgotten, or never had one: made with Google). */
  const [linkMode, setLinkMode] = useState(false)
  const [sentTo, setSentTo] = useState<string | null>(null)

  const sendLink = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const result = await requestPasswordLink(email.trim())
    setBusy(false)
    if (result.ok) setSentTo(email.trim())
    else setError(result.message)
  }

  if (linkMode) {
    return (
      <main className="admin-center">
        <form className="admin-card admin-sign-in" onSubmit={sendLink}>
          <h1>Choose a password</h1>
          {sentTo ? (
            <p role="status">
              If {sentTo} has an Ekagram account, an email with a link to choose a password is on its way. The link
              lasts an hour.
            </p>
          ) : (
            <>
              <p className="admin-muted">
                Forgot your password, or signed up with Google and never had one? We’ll email you a link to choose one.
              </p>
              <label className="admin-field">
                <span>Email</span>
                <input
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </label>
              {error && (
                <p className="admin-error" role="alert">
                  {error}
                </p>
              )}
              <button type="submit" className="admin-btn admin-btn-primary" disabled={busy}>
                Email me a link
              </button>
            </>
          )}
          <button
            type="button"
            className="admin-link"
            onClick={() => {
              setLinkMode(false)
              setSentTo(null)
              setError(null)
            }}
          >
            Back to sign in
          </button>
        </form>
      </main>
    )
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const result = await signIn(email, password)
    setBusy(false)
    if (result.ok) onSignedIn()
    else setError(result.message)
  }

  return (
    <main className="admin-center">
      <form className="admin-card admin-sign-in" onSubmit={submit}>
        <h1>Ekagram Admin</h1>
        {notice && (
          <p className="admin-error" role="alert">
            {notice}
          </p>
        )}
        <label className="admin-field">
          <span>Email</span>
          <input
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </label>
        <label className="admin-field">
          <span>Password</span>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        {error && (
          <p className="admin-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="admin-btn admin-btn-primary" disabled={busy}>
          Sign in
        </button>
        <button
          type="button"
          className="admin-link"
          onClick={() => {
            setLinkMode(true)
            setError(null)
          }}
        >
          Forgot your password, or signed up with Google?
        </button>
      </form>
    </main>
  )
}

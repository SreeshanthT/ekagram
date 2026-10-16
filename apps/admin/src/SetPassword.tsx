import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@ekagram/contract/constants'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { setPasswordWithToken } from './session'

/**
 * Where the emailed link lands (/reset-password?token=…, or ?error=INVALID_TOKEN when it's expired):
 * choose a password, a first one for an account made with Google or a new one for a forgotten one.
 * Shown signed in or not; setting it signs out everywhere, so the admin signs in with it next.
 */
export function SetPassword({ onDone }: { onDone: () => void }) {
  const params = new URLSearchParams(window.location.search)
  const token = params.get('token')
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [expired, setExpired] = useState(!token || params.get('error') === 'INVALID_TOKEN')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const navigate = useNavigate()

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (password !== again) {
      setError('The two passwords don’t match.')
      return
    }
    setBusy(true)
    setError(null)
    const result = await setPasswordWithToken(token!, password)
    setBusy(false)
    if (result.ok) setDone(true)
    else if (result.expired) setExpired(true)
    else setError(result.message)
  }

  const toSignIn = () => {
    navigate('/', { replace: true })
    onDone()
  }

  return (
    <main className="admin-center">
      {done ? (
        <div className="admin-card">
          <h1>Password set</h1>
          <p>You’ve been signed out everywhere. Sign in with your email and the new password.</p>
          <button className="admin-btn admin-btn-primary" onClick={toSignIn}>
            Sign in
          </button>
        </div>
      ) : expired ? (
        <div className="admin-card">
          <h1>Link expired</h1>
          <p>This link has expired or was already used. Links last an hour; ask for a new one from the sign-in page.</p>
          <button className="admin-btn admin-btn-primary" onClick={toSignIn}>
            Back to sign in
          </button>
        </div>
      ) : (
        <form className="admin-card" onSubmit={submit}>
          <h1>Choose a password</h1>
          <p className="admin-muted">
            At least {PASSWORD_MIN_LENGTH} characters. You’ll use it to sign in here and to confirm sensitive changes.
          </p>
          <label className="admin-field">
            <span>New password</span>
            <input
              type="password"
              autoComplete="new-password"
              minLength={PASSWORD_MIN_LENGTH}
              maxLength={PASSWORD_MAX_LENGTH}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
          <label className="admin-field">
            <span>Type it again</span>
            <input
              type="password"
              autoComplete="new-password"
              minLength={PASSWORD_MIN_LENGTH}
              maxLength={PASSWORD_MAX_LENGTH}
              value={again}
              onChange={(e) => setAgain(e.target.value)}
              required
            />
          </label>
          {error && (
            <p className="admin-error" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="admin-btn admin-btn-primary" disabled={busy}>
            Set password
          </button>
        </form>
      )}
    </main>
  )
}

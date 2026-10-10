import { useState } from 'react'
import { signIn } from './session'

/** The admin dashboard's sign-in: an Ekagram account with the admin role. */
export function SignIn({ notice, onSignedIn }: { notice?: string; onSignedIn: () => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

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
      </form>
    </main>
  )
}

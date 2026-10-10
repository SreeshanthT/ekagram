import { useEffect, useRef, useState } from 'react'
import { ApiError, api } from './api'

/**
 * Asks for the admin's password when a sensitive action needs a recent confirmation (#153), and
 * registers itself as the API client's step-up prompt: the action carries on once it's confirmed.
 */
export function StepUpDialog({ onConfirmed }: { onConfirmed: (until: string) => void }) {
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const settle = useRef<((confirmed: boolean) => void) | null>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    api.onStepUp(
      () =>
        new Promise<boolean>((resolve) => {
          settle.current = resolve
          setPassword('')
          setError(null)
          setOpen(true)
        })
    )
    return () => api.onStepUp(null)
  }, [])

  useEffect(() => {
    if (open) input.current?.focus()
  }, [open])

  const finish = (confirmed: boolean) => {
    setOpen(false)
    settle.current?.(confirmed)
    settle.current = null
  }

  const confirm = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      // Not through the step-up retry: this is the step-up.
      const { stepUpUntil } = await api.send<{ stepUpUntil: string }>('POST', '/admin/step-up', { password })
      onConfirmed(stepUpUntil)
      finish(true)
    } catch (err) {
      const reason = err instanceof ApiError ? (err.details as { reason?: string } | undefined)?.reason : undefined
      setError(
        reason === 'wrong_password'
          ? 'That password isn’t right.'
          : err instanceof ApiError && err.code !== 'unavailable' && err.code !== 'offline'
            ? err.message
            : 'Couldn’t confirm. Try again.'
      )
    } finally {
      setBusy(false)
    }
  }

  if (!open) return null
  return (
    <div className="admin-overlay" onClick={() => finish(false)}>
      <form
        className="admin-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="step-up-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && finish(false)}
        onSubmit={confirm}
      >
        <h2 id="step-up-title">Confirm it’s you</h2>
        <p className="admin-muted">This change needs your password. You won’t be asked again for 10 minutes.</p>
        <label className="admin-field">
          <span>Password</span>
          <input
            ref={input}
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
        <div className="admin-actions">
          <button type="button" className="admin-btn" onClick={() => finish(false)}>
            Cancel
          </button>
          <button type="submit" className="admin-btn admin-btn-primary" disabled={busy || !password}>
            Confirm
          </button>
        </div>
      </form>
    </div>
  )
}

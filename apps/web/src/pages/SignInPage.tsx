import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import type { AccountFailure } from '@ekagram/contract'
import { auth, useSession } from '../auth/session'
import { AuthLayout, Field, Notice } from '../components/AuthLayout'
import { GoogleSignIn } from '../components/GoogleSignIn'

export function SignInPage() {
  const { t } = useTranslation()
  const refresh = useSession((s) => s.refresh)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<AccountFailure | null>(null)
  /** The address that couldn't sign in because it isn't confirmed yet (a new link goes there). */
  const [unconfirmed, setUnconfirmed] = useState<string | null>(null)
  const [resend, setResend] = useState<'idle' | 'sending' | 'sent'>('idle')

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const address = email.trim()
    setBusy(true)
    setFailure(null)
    setResend('idle')
    const result = await auth.signIn(address, password)
    // Signed in: once the session is known, the sign-in route itself sends the user home.
    const known = result.ok ? await refresh() : result
    setBusy(false)
    if (!known.ok) {
      setFailure(known.reason)
      setUnconfirmed(known.reason === 'email_not_verified' ? address : null)
    }
  }

  const sendLink = async () => {
    if (!unconfirmed || resend !== 'idle') return
    setResend('sending')
    const result = await auth.resendVerification(unconfirmed)
    if (result.ok) {
      setResend('sent')
    } else {
      setResend('idle')
      setFailure(result.reason)
    }
  }

  return (
    <AuthLayout
      title={t('web.auth.signInTitle')}
      footer={
        <>
          <Link to="/sign-up">{t('web.auth.noAccount')}</Link>
          <Link to="/forgot-password">{t('web.auth.forgot')}</Link>
        </>
      }
    >
      <GoogleSignIn from="/sign-in" />
      <form className="auth-form" onSubmit={submit}>
        <Field
          label={t('account.email')}
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Field
          label={t('account.password')}
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {failure && <Notice kind="error">{t(`account.errors.${failure}`)}</Notice>}
        {unconfirmed && resend !== 'sent' && (
          <button
            type="button"
            className="auth-link-button"
            onClick={() => void sendLink()}
            disabled={resend === 'sending'}
          >
            {t('web.auth.resend')}
          </button>
        )}
        {resend === 'sent' && <Notice kind="info">{t('web.auth.resent', { email: unconfirmed })}</Notice>}
        <button className="auth-submit" type="submit" disabled={busy}>
          {busy ? t('account.working') : t('account.signIn')}
        </button>
      </form>
    </AuthLayout>
  )
}

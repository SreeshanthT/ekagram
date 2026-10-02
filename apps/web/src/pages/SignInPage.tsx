import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import type { AccountFailure } from '@ekagram/contract'
import { auth, useSession } from '../auth/session'
import { AuthLayout, Field, Notice } from '../components/AuthLayout'

export function SignInPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const refresh = useSession((s) => s.refresh)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<AccountFailure | null>(null)
  const [resent, setResent] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setFailure(null)
    setResent(false)
    const result = await auth.signIn(email.trim(), password)
    if (result.ok) {
      await refresh()
      navigate('/', { replace: true })
    } else {
      setFailure(result.reason)
      setBusy(false)
    }
  }

  const resend = async () => {
    const result = await auth.resendVerification(email.trim())
    if (result.ok) setResent(true)
    else setFailure(result.reason)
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
        {failure === 'email_not_verified' && !resent && (
          <button type="button" className="auth-link-button" onClick={() => void resend()}>
            {t('web.auth.resend')}
          </button>
        )}
        {resent && <Notice kind="info">{t('web.auth.resent', { email: email.trim() })}</Notice>}
        <button className="auth-submit" type="submit" disabled={busy}>
          {busy ? t('account.working') : t('account.signIn')}
        </button>
      </form>
    </AuthLayout>
  )
}

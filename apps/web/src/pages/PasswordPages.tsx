import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router'
import type { AccountFailure } from '@ekagram/contract'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@ekagram/contract/constants'
import { auth, useSession } from '../auth/session'
import { AuthLayout, Field, Notice } from '../components/AuthLayout'

/** Asks for a reset link. The answer is the same whether or not the address has an account. */
export function ForgotPasswordPage() {
  const { t } = useTranslation()
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<AccountFailure | null>(null)
  const [sent, setSent] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setFailure(null)
    const result = await auth.requestPasswordReset(email.trim())
    setBusy(false)
    if (result.ok) setSent(true)
    else setFailure(result.reason)
  }

  return (
    <AuthLayout title={t('web.auth.forgotTitle')} footer={<Link to="/sign-in">{t('web.auth.backToSignIn')}</Link>}>
      {sent ? (
        <p className="auth-text">{t('web.auth.resetSent', { email: email.trim() })}</p>
      ) : (
        <form className="auth-form" onSubmit={submit}>
          <p className="auth-text">{t('web.auth.forgotIntro')}</p>
          <Field
            label={t('account.email')}
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          {failure && <Notice kind="error">{t(`account.errors.${failure}`)}</Notice>}
          <button className="auth-submit" type="submit" disabled={busy}>
            {busy ? t('account.working') : t('web.auth.sendResetLink')}
          </button>
        </form>
      )}
    </AuthLayout>
  )
}

/** Where the reset email's link lands: with ?token=..., or ?error=INVALID_TOKEN when it's expired. */
export function ResetPasswordPage() {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const token = params.get('token')
  const forget = useSession((s) => s.forget)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<AccountFailure | null>(null)
  const [linkInvalid, setLinkInvalid] = useState(false)
  const [done, setDone] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!token) return
    setBusy(true)
    setFailure(null)
    const result = await auth.resetPassword(token, password)
    setBusy(false)
    if (result.ok) {
      // The API signed out every session, this browser's too.
      forget()
      setDone(true)
    } else if (result.code === 'INVALID_TOKEN') {
      setLinkInvalid(true)
    } else {
      setFailure(result.reason)
    }
  }

  if (!token || params.has('error') || linkInvalid) {
    return (
      <AuthLayout
        title={t('web.auth.resetTitle')}
        footer={<Link to="/forgot-password">{t('web.auth.newResetLink')}</Link>}
      >
        <Notice kind="error">{t('web.auth.resetLinkInvalid')}</Notice>
      </AuthLayout>
    )
  }

  if (done) {
    return (
      <AuthLayout title={t('web.auth.resetTitle')} footer={<Link to="/sign-in">{t('account.signIn')}</Link>}>
        <p className="auth-text">{t('web.auth.resetDone')}</p>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title={t('web.auth.resetTitle')}>
      <form className="auth-form" onSubmit={submit}>
        <Field
          label={t('web.auth.newPassword')}
          type="password"
          autoComplete="new-password"
          required
          minLength={PASSWORD_MIN_LENGTH}
          maxLength={PASSWORD_MAX_LENGTH}
          hint={t('account.passwordRule', { count: PASSWORD_MIN_LENGTH })}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {failure && <Notice kind="error">{t(`account.errors.${failure}`)}</Notice>}
        <button className="auth-submit" type="submit" disabled={busy}>
          {busy ? t('account.working') : t('web.auth.setPassword')}
        </button>
      </form>
    </AuthLayout>
  )
}

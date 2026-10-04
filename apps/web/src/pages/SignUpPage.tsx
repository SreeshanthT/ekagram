import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import type { AccountFailure } from '@ekagram/contract'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@ekagram/contract/constants'
import { auth } from '../auth/session'
import { AuthLayout, Field, Notice } from '../components/AuthLayout'
import { GoogleSignIn } from '../components/GoogleSignIn'

export function SignUpPage() {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<AccountFailure | null>(null)
  const [sentTo, setSentTo] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setFailure(null)
    const result = await auth.signUp(name.trim(), email.trim(), password)
    setBusy(false)
    if (result.ok) setSentTo(email.trim())
    else setFailure(result.reason)
  }

  if (sentTo) {
    return (
      <AuthLayout
        title={t('web.auth.checkEmailTitle')}
        footer={<Link to="/sign-in">{t('web.auth.backToSignIn')}</Link>}
      >
        <p className="auth-text">{t('web.auth.checkEmail', { email: sentTo })}</p>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title={t('web.auth.signUpTitle')} footer={<Link to="/sign-in">{t('web.auth.haveAccount')}</Link>}>
      <GoogleSignIn from="/sign-up" />
      <form className="auth-form" onSubmit={submit}>
        <Field
          label={t('account.name')}
          autoComplete="name"
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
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
          {busy ? t('account.working') : t('account.createAccount')}
        </button>
      </form>
    </AuthLayout>
  )
}

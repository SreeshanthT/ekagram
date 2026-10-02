import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router'
import { auth, useSession } from '../auth/session'
import { AuthLayout, Field, Notice } from '../components/AuthLayout'

/**
 * Where the confirmation email's link lands. Confirming signs the browser in (the API sets the
 * session cookie before redirecting here); an expired or used link comes back with ?error=...
 */
export function VerifiedPage() {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const failed = params.has('error')
  const user = useSession((s) => s.user)
  const refresh = useSession((s) => s.refresh)
  const [email, setEmail] = useState('')
  const [resent, setResent] = useState(false)

  useEffect(() => {
    if (!failed) void refresh()
  }, [failed, refresh])

  const resend = async (e: FormEvent) => {
    e.preventDefault()
    if ((await auth.resendVerification(email.trim())).ok) setResent(true)
  }

  if (failed) {
    return (
      <AuthLayout
        title={t('web.auth.verifyFailedTitle')}
        footer={<Link to="/sign-in">{t('web.auth.backToSignIn')}</Link>}
      >
        <Notice kind="error">{t('web.auth.verifyFailed')}</Notice>
        {resent ? (
          <Notice kind="info">{t('web.auth.resent', { email: email.trim() })}</Notice>
        ) : (
          <form className="auth-form" onSubmit={resend}>
            <Field
              label={t('account.email')}
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <button className="auth-submit" type="submit">
              {t('web.auth.resend')}
            </button>
          </form>
        )}
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title={t('web.auth.verifiedTitle')}>
      <p className="auth-text">{t('web.auth.verified')}</p>
      <Link className="auth-submit" to={user ? '/' : '/sign-in'}>
        {user ? t('web.auth.continue') : t('account.signIn')}
      </Link>
    </AuthLayout>
  )
}

import { useTranslation } from 'react-i18next'
import { useSession } from '../auth/session'
import { AuthLayout } from '../components/AuthLayout'

/**
 * Signed in. The timer, tasks and stats come to the web with its platform layer (#124 signed in,
 * #125 without an account); until then this confirms the account works.
 */
export function HomePage() {
  const { t } = useTranslation()
  const user = useSession((s) => s.user)
  const signOut = useSession((s) => s.signOut)

  return (
    <AuthLayout title={t('web.home.title', { name: user?.name ?? '' })}>
      <p className="auth-text">{t('account.signedInAs', { email: user?.email ?? '' })}</p>
      <p className="auth-text">{t('web.home.comingSoon')}</p>
      <button className="auth-submit auth-secondary" type="button" onClick={() => void signOut()}>
        {t('account.signOut')}
      </button>
    </AuthLayout>
  )
}

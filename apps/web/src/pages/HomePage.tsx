import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AccountFailure } from '@ekagram/contract'
import { useSession } from '../auth/session'
import { AuthLayout, Notice } from '../components/AuthLayout'

/**
 * Signed in. The timer, tasks and stats come to the web with its platform layer (#124 signed in,
 * #125 without an account); until then this confirms the account works.
 */
export function HomePage() {
  const { t } = useTranslation()
  const user = useSession((s) => s.user)
  const signOut = useSession((s) => s.signOut)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<AccountFailure | null>(null)

  // Signed out only once the server agrees: on a shared computer, a sign-out that didn't happen
  // must not look like one that did.
  const end = async () => {
    setBusy(true)
    setFailure(null)
    const result = await signOut()
    if (!result.ok) {
      setFailure(result.reason)
      setBusy(false)
    }
  }

  return (
    <AuthLayout title={t('web.home.title', { name: user?.name ?? '' })}>
      <p className="auth-text">{t('account.signedInAs', { email: user?.email ?? '' })}</p>
      <p className="auth-text">{t('web.home.comingSoon')}</p>
      {failure && (
        <Notice kind="error">{t('web.home.signOutFailed', { reason: t(`account.errors.${failure}`) })}</Notice>
      )}
      <button className="auth-submit auth-secondary" type="button" onClick={() => void end()} disabled={busy}>
        {busy ? t('account.working') : t('account.signOut')}
      </button>
    </AuthLayout>
  )
}

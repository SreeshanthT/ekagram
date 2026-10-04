import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AccountFailure } from '@ekagram/contract'
import { auth } from '../auth/session'
import { Notice } from './AuthLayout'

/**
 * "Continue with Google" on the sign-in and sign-up pages, when the server offers it. Google's page
 * opens in this tab; Google returns to the API, which signs this browser in (its cookie) and comes
 * back to the app - or to the sign-in page with ?error= when it didn't work out.
 */
export function GoogleSignIn() {
  const { t } = useTranslation()
  const [offered, setOffered] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<AccountFailure | 'google' | null>(() =>
    new URLSearchParams(window.location.search).has('error') ? 'google' : null
  )

  useEffect(() => {
    let current = true
    void auth.providers().then((p) => {
      if (current) setOffered(p.google)
    })
    return () => {
      current = false
    }
  }, [])

  if (!offered) return null

  const start = async () => {
    setBusy(true)
    setFailure(null)
    const result = await auth.signInWithGoogle()
    if (result.ok) {
      window.location.assign(result.value.url)
      return
    }
    setBusy(false)
    setFailure(result.reason)
  }

  return (
    <div className="auth-google">
      {failure && (
        <Notice kind="error">
          {failure === 'google' ? t('web.auth.googleFailed') : t(`account.errors.${failure}`)}
        </Notice>
      )}
      <button type="button" className="auth-submit auth-secondary" disabled={busy} onClick={() => void start()}>
        {busy ? t('account.working') : t('account.google.continue')}
      </button>
      <p className="auth-divider">{t('account.google.or')}</p>
    </div>
  )
}

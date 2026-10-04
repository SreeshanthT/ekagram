import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AccountFailure } from '@ekagram/contract'
import { auth } from '../auth/session'
import { Notice } from './AuthLayout'

/** Asked once per page load, shared by the sign-in and sign-up pages. */
let offeredOnce: Promise<boolean> | null = null
const googleOffered = () => (offeredOnce ??= auth.providers().then((p) => p.google))

/** What Google's round trip came back with (?error=), taken off the address so a reload doesn't
 *  show it again. */
function takeReturnedError(): AccountFailure | 'google' | null {
  const url = new URL(window.location.href)
  const error = url.searchParams.get('error')
  if (error === null) return null
  url.searchParams.delete('error')
  window.history.replaceState(window.history.state, '', url.toString())
  return error === 'access_denied' || error === 'cancelled' ? 'cancelled' : 'google'
}

/**
 * "Continue with Google" on the sign-in and sign-up pages, when the server offers it. Google's page
 * opens in this tab; Google returns to the API, which signs this browser in (its cookie) and comes
 * back to the app - or to the page this started from, with ?error=, when it didn't work out.
 */
export function GoogleSignIn({ from }: { from: '/sign-in' | '/sign-up' }) {
  const { t } = useTranslation()
  const [offered, setOffered] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<AccountFailure | 'google' | null>(takeReturnedError)

  useEffect(() => {
    let current = true
    void googleOffered().then((google) => {
      if (current) setOffered(google)
    })
    // Back from Google's page with the browser's back button: the page is as it was left, so the
    // button would stay "working".
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setBusy(false)
    }
    window.addEventListener('pageshow', onShow)
    return () => {
      current = false
      window.removeEventListener('pageshow', onShow)
    }
  }, [])

  const start = async () => {
    setBusy(true)
    setFailure(null)
    const result = await auth.signInWithGoogle(from)
    if (result.ok) {
      window.location.assign(result.value.url)
      return
    }
    setBusy(false)
    setFailure(result.reason)
  }

  const notice = failure && (
    <Notice kind="error">{failure === 'google' ? t('web.auth.googleFailed') : t(`account.errors.${failure}`)}</Notice>
  )
  // Not offered (or not known yet): only how the last try went, if anything.
  if (!offered) return notice ? <div className="auth-google">{notice}</div> : null

  return (
    <div className="auth-google">
      {notice}
      <button type="button" className="auth-submit auth-secondary" disabled={busy} onClick={() => void start()}>
        {busy ? t('account.working') : t('account.google.continue')}
      </button>
      <p className="auth-divider">{t('account.google.or')}</p>
    </div>
  )
}

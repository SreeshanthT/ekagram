import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { App, configurePlatform } from '@ekagram/ui'
import '@ekagram/ui/styles/global.css'
import { localPlatform } from '../local/localPlatform'
import { AuthLayout, Notice } from '../components/AuthLayout'

/**
 * Ekagram without an account (#125): the shared app over this browser's own storage, with a bar
 * saying where the data lives and how to sync it. Loaded as its own chunk (the app, Dexie, sounds).
 */
export function LocalApp() {
  const { t } = useTranslation()
  const [state, setState] = useState<'opening' | 'ready' | 'failed'>('opening')

  useEffect(() => {
    let cancelled = false
    // The same platform every time this page shows the app: a timer started before visiting the sign-in
    // page is still running when the user comes back.
    localPlatform()
      .then((platform) => {
        configurePlatform(platform)
        if (!cancelled) setState('ready')
      })
      .catch((err) => {
        // IndexedDB can be unavailable (some private windows, storage disabled or full).
        console.error('Could not open local storage', err)
        if (!cancelled) setState('failed')
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (state === 'failed') {
    return (
      <AuthLayout title={t('web.local.unavailableTitle')} footer={<Link to="/sign-in">{t('account.signIn')}</Link>}>
        <Notice kind="error">{t('web.local.unavailable')}</Notice>
      </AuthLayout>
    )
  }
  if (state === 'opening') return <div className="app-loading" aria-busy="true" />

  return (
    <div className="web-local">
      <p className="web-local-bar">
        {t('web.local.bar')} <Link to="/sign-in">{t('account.signIn')}</Link> ·{' '}
        <Link to="/sign-up">{t('account.createAccount')}</Link>
      </p>
      <App />
    </div>
  )
}

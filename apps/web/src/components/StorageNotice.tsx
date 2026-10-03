import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

const DISMISSED_KEY = 'ekagram.storageNoticeSeen'

const seen = () => {
  try {
    return localStorage.getItem(DISMISSED_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * The cookie and storage notice (#129). Ekagram only uses what it needs to work: the sign-in cookie
 * and this browser's own storage for your data, so there's nothing to opt in or out of yet, only to
 * be told about. When ads or analytics come (ADR 0007), a consent choice replaces this, before they
 * load.
 */
export function StorageNotice() {
  const { t } = useTranslation()
  const [hidden, setHidden] = useState(seen)
  // While it shows, pages get room below their content, so it never sits over the last links.
  useEffect(() => {
    if (hidden) return
    document.body.classList.add('has-storage-notice')
    return () => document.body.classList.remove('has-storage-notice')
  }, [hidden])
  if (hidden) return null
  const dismiss = () => {
    try {
      localStorage.setItem(DISMISSED_KEY, '1')
    } catch {
      // Not remembered: it shows again next time.
    }
    setHidden(true)
  }
  return (
    <div className="web-banner storage-notice" role="region" aria-label={t('web.notice.label')}>
      <p>
        {t('web.notice.text')} <Link to="/privacy#cookies">{t('web.notice.details')}</Link>
      </p>
      <button type="button" onClick={dismiss}>
        {t('web.notice.ok')}
      </button>
    </div>
  )
}

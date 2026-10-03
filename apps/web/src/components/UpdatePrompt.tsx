import { useTranslation } from 'react-i18next'
import { useRegisterSW } from 'virtual:pwa-register/react'

/**
 * Registers the service worker (#128) and, when a new version has been deployed, offers to load it.
 * Never automatic: a reload mid-session would interrupt the timer's page.
 */
export function UpdatePrompt() {
  const { t } = useTranslation()
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker
  } = useRegisterSW({
    onRegisterError: (err) => console.error('Could not set up offline use', err)
  })

  if (!needRefresh) return null
  return (
    <div className="web-update" role="status">
      <span>{t('web.update.ready')}</span>
      <button type="button" onClick={() => void updateServiceWorker(true)}>
        {t('web.update.reload')}
      </button>
      <button type="button" className="web-update-later" onClick={() => setNeedRefresh(false)}>
        {t('web.update.later')}
      </button>
    </div>
  )
}

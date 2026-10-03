import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useRegisterSW } from 'virtual:pwa-register/react'

/** How often an open app (a timer is often left open for days) checks for a new version. */
const UPDATE_CHECK_MS = 60 * 60 * 1000

/**
 * Registers the service worker (#128) and, when a new version has been deployed, offers to load it.
 * Never automatic: a reload mid-session would interrupt the timer. Only the tab where Reload was
 * pressed reloads; others keep running and keep offering it.
 */
export function UpdatePrompt() {
  const { t } = useTranslation()
  const asked = useRef(false)
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker
  } = useRegisterSW({
    onRegisteredSW: (_url, registration) => {
      if (registration) setInterval(() => void registration.update().catch(() => {}), UPDATE_CHECK_MS)
    },
    // The new version took over (this tab's Reload, or another tab's): reload only if it was this one.
    onNeedReload: () => {
      if (asked.current) window.location.reload()
    },
    onRegisterError: (err) => console.error('Could not set up offline use', err)
  })

  if (!needRefresh) return null
  return (
    <div className="web-banner web-update" role="status">
      <span>{t('web.update.ready')}</span>
      <button
        type="button"
        onClick={() => {
          asked.current = true
          void updateServiceWorker(true)
        }}
      >
        {t('web.update.reload')}
      </button>
      <button type="button" className="web-update-later" onClick={() => setNeedRefresh(false)}>
        {t('web.update.later')}
      </button>
    </div>
  )
}

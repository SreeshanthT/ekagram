import { useTranslation } from 'react-i18next'
import { platform } from '../../platform'
import { useRemoteConfig } from '../../state/remoteConfigStore'

/**
 * Says this app is too old to keep using (#159: older than the remote config's minimum for its
 * platform). The web reloads into the new version; the desktop app has to be updated.
 */
export function UpdateRequired() {
  const { t } = useTranslation()
  const required = useRemoteConfig((s) => s.updateRequired)
  const app = useRemoteConfig((s) => s.app)
  if (!required || !app) return null
  return (
    <div className="top-notice update-required" role="alert">
      <span>{t(app.platform === 'web' ? 'app.updateRequired.web' : 'app.updateRequired.desktop')}</span>
      {platform.app.update && (
        <button type="button" className="btn btn-primary" onClick={() => void platform.app.update?.()}>
          {t('app.updateRequired.reload')}
        </button>
      )}
    </div>
  )
}

import { useTranslation } from 'react-i18next'
import { isRouteErrorResponse, Link, useRouteError } from 'react-router'
import { AuthLayout } from './AuthLayout'

/** The router's error boundary: an unknown address, or a page that crashed or failed to load. */
export function RouteError() {
  const { t } = useTranslation()
  const error = useRouteError()
  const notFound = isRouteErrorResponse(error) && error.status === 404
  if (!notFound) console.error('Page failed', error)

  return (
    <AuthLayout
      title={notFound ? t('web.error.notFoundTitle') : t('web.error.title')}
      footer={<Link to="/">{t('web.error.home')}</Link>}
    >
      <p className="auth-text">{notFound ? t('web.error.notFound') : t('web.error.message')}</p>
      {!notFound && (
        <button className="auth-submit" type="button" onClick={() => window.location.reload()}>
          {t('web.error.reload')}
        </button>
      )}
    </AuthLayout>
  )
}

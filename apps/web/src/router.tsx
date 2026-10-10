import { useEffect } from 'react'
import { createBrowserRouter, Navigate, Outlet, ScrollRestoration } from 'react-router'
import { useTranslation } from 'react-i18next'
import { useSession } from './auth/session'
import { AuthLayout, Notice } from './components/AuthLayout'
import { RouteError } from './components/RouteError'
import { StorageNotice } from './components/StorageNotice'

/**
 * Checks the session, then renders its routes. Until the server has answered once, nobody is treated
 * as signed out: if it can't be reached, this says so and retries (on demand, when the browser comes
 * back online, or when the tab is shown again). A later failure keeps the page and shows a banner.
 */
function SessionGate() {
  const { t } = useTranslation()
  const user = useSession((s) => s.user)
  const problem = useSession((s) => s.problem)
  const refresh = useSession((s) => s.refresh)

  useEffect(() => {
    void useSession.getState().refresh()
  }, [])
  useEffect(() => {
    if (!problem) return
    const retry = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    window.addEventListener('online', retry)
    document.addEventListener('visibilitychange', retry)
    return () => {
      window.removeEventListener('online', retry)
      document.removeEventListener('visibilitychange', retry)
    }
  }, [problem, refresh])

  if (user === undefined && !problem) return <div className="app-loading" aria-busy="true" />
  if (user === undefined) {
    return (
      <AuthLayout title={t('web.unreachable.title')}>
        <Notice kind="error">{t(`account.errors.${problem}`)}</Notice>
        <button className="auth-submit" type="button" onClick={() => void refresh()}>
          {t('web.unreachable.retry')}
        </button>
      </AuthLayout>
    )
  }
  return (
    <>
      {problem && (
        <p className="app-offline" role="status">
          {t(`account.errors.${problem}`)}
        </p>
      )}
      <Outlet />
    </>
  )
}

/**
 * Every page: the scroll position follows navigation (top of a new page, an #anchor's section, back to
 * where you were), and the storage notice shows until dismissed.
 */
function Root() {
  return (
    <>
      <Outlet />
      <StorageNotice />
      <ScrollRestoration />
    </>
  )
}

/** Sign-in and sign-up pages; someone already signed in goes home. */
function SignedOut() {
  const user = useSession((s) => s.user)
  return user ? <Navigate to="/" replace /> : <Outlet />
}

// Each page is its own chunk, so the first load only fetches the page it shows.
export const router = createBrowserRouter([
  {
    element: <Root />,
    errorElement: <RouteError />,
    // Shown while the first page's chunk loads.
    hydrateFallbackElement: <div className="app-loading" aria-busy="true" />,
    children: [
      // The public site (#129): readable without the API (offline, or while it's down), signed in or out.
      { path: 'welcome', lazy: () => import('./pages/LandingPage').then((m) => ({ Component: m.LandingPage })) },
      { path: 'privacy', lazy: () => import('./pages/legal/PrivacyPage').then((m) => ({ Component: m.PrivacyPage })) },
      { path: 'terms', lazy: () => import('./pages/legal/TermsPage').then((m) => ({ Component: m.TermsPage })) },
      {
        element: <SessionGate />,
        children: [
          // Signed out: the app on this browser's storage. Signed in: the account's (#124). Every other
          // path is a place in it (#235: /tasks/week, /calendar/…): one route, so moving between
          // places never remounts the app, and an unknown path opens the app where it fits best.
          { path: '*', lazy: () => import('./pages/StartPage').then((m) => ({ Component: m.StartPage })) },
          {
            element: <SignedOut />,
            children: [
              { path: 'sign-in', lazy: () => import('./pages/SignInPage').then((m) => ({ Component: m.SignInPage })) },
              { path: 'sign-up', lazy: () => import('./pages/SignUpPage').then((m) => ({ Component: m.SignUpPage })) }
            ]
          },
          // Reachable either way: email links can be opened in a browser that is signed in or not.
          { path: 'verified', lazy: () => import('./pages/VerifiedPage').then((m) => ({ Component: m.VerifiedPage })) },
          {
            path: 'forgot-password',
            lazy: () => import('./pages/PasswordPages').then((m) => ({ Component: m.ForgotPasswordPage }))
          },
          {
            path: 'reset-password',
            lazy: () => import('./pages/PasswordPages').then((m) => ({ Component: m.ResetPasswordPage }))
          }
        ]
      }
    ]
  }
])

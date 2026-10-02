import { useEffect } from 'react'
import { createBrowserRouter, Navigate, Outlet } from 'react-router'
import { useTranslation } from 'react-i18next'
import { useSession } from './auth/session'
import { RouteError } from './components/RouteError'

/** Checks the session once, then renders its routes; shows a quiet placeholder until it knows. */
function SessionGate() {
  const { t } = useTranslation()
  const user = useSession((s) => s.user)
  const offline = useSession((s) => s.offline)
  const refresh = useSession((s) => s.refresh)
  useEffect(() => {
    if (user === undefined) void refresh()
  }, [user, refresh])

  if (user === undefined) return <div className="app-loading" aria-busy="true" />
  return (
    <>
      {offline && (
        <p className="app-offline" role="status">
          {t('account.errors.offline')}
        </p>
      )}
      <Outlet />
    </>
  )
}

/** Pages for signed-in users; others go to sign in. */
function SignedIn() {
  const user = useSession((s) => s.user)
  return user ? <Outlet /> : <Navigate to="/sign-in" replace />
}

/** Sign-in and sign-up pages; someone already signed in goes home. */
function SignedOut() {
  const user = useSession((s) => s.user)
  return user ? <Navigate to="/" replace /> : <Outlet />
}

// Each page is its own chunk, so the first load only fetches the page it shows.
export const router = createBrowserRouter([
  {
    element: <SessionGate />,
    errorElement: <RouteError />,
    children: [
      {
        element: <SignedIn />,
        children: [{ index: true, lazy: () => import('./pages/HomePage').then((m) => ({ Component: m.HomePage })) }]
      },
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
      },
      { path: '*', loader: () => Promise.reject(new Response('Not found', { status: 404 })) }
    ]
  }
])

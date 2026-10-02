import { lazy, Suspense } from 'react'
import { useSession } from '../auth/session'

const LocalApp = lazy(() => import('./LocalApp').then((m) => ({ default: m.LocalApp })))
const AccountApp = lazy(() => import('./AccountApp').then((m) => ({ default: m.AccountApp })))

/** The address everyone starts at: the app on this browser's own storage when signed out (#125), the
 *  account's, kept in sync, when signed in (#124). */
export function StartPage() {
  const user = useSession((s) => s.user)
  return (
    <Suspense fallback={<div className="app-loading" aria-busy="true" />}>
      {user ? <AccountApp user={user} /> : <LocalApp />}
    </Suspense>
  )
}

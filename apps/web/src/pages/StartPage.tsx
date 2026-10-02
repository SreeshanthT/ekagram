import { lazy, Suspense } from 'react'
import { useSession } from '../auth/session'
import { HomePage } from './HomePage'

const LocalApp = lazy(() => import('./LocalApp').then((m) => ({ default: m.LocalApp })))

/** The address everyone starts at: the app on this browser's storage when signed out (#125); the
 *  signed-in app arrives with sync (#124). */
export function StartPage() {
  const user = useSession((s) => s.user)
  if (user) return <HomePage />
  return (
    <Suspense fallback={<div className="app-loading" aria-busy="true" />}>
      <LocalApp />
    </Suspense>
  )
}

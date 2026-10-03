import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { App } from '@ekagram/ui'
import '@ekagram/ui/styles/global.css'
import type { SessionUser } from '../auth/authClient'
import { createAccountPlatform, type AccountPlatform } from '../local/accountPlatform'
import { accountDatabaseName, openLocalDatabase } from '../local/db'
import { createLocalStore } from '../local/store'
import { savedTimer } from '../local/browserTimer'
import { AuthLayout, Notice } from '../components/AuthLayout'
import { useAppPlatform } from './useAppPlatform'
import { FocusOverlay } from '../components/FocusOverlay'

// The signed-in app (#124): the shared UI over the account's own copy in this browser, kept in sync.
// Before it opens for the first time, a browser that was used without an account asks what to do with
// that data: add it to the account (it uploads), or keep it separate (it's still there signed out).

let opened: { userId: string; platform: Promise<AccountPlatform> } | null = null

function platformFor(user: SessionUser): Promise<AccountPlatform> {
  if (opened?.userId !== user.id) {
    opened = {
      userId: user.id,
      platform: createAccountPlatform(user).catch((err) => {
        opened = null
        throw err
      })
    }
  }
  return opened.platform
}

/** What this browser holds from being used signed out, and whether this account already decided. */
async function pendingLocalData(userId: string): Promise<number> {
  const local = openLocalDatabase()
  try {
    if ((await local.kv.get(`decided:${userId}`))?.value) return 0
    const { records, settings } = await createLocalStore(local).countRecords()
    return records + (settings > 0 ? 1 : 0)
  } finally {
    local.close()
  }
}

/** Moves the browser's signed-out data into the account: copied in and queued for upload, then
 *  removed from local mode (it now lives in the account). */
async function addLocalDataToAccount(userId: string): Promise<void> {
  const local = openLocalDatabase()
  const account = openLocalDatabase(accountDatabaseName(userId))
  try {
    const store = createLocalStore(account, { syncing: true })
    await store.adopt(local)
    // The first upload's size, for the progress bar in Settings → Account.
    await account.kv.put({ key: 'sync.uploadTotal', value: await account.outbox.count() })
    // The signed-out timer may be linked to a task that now lives in the account.
    savedTimer('local').clear()
    // A tab already signed in to this account syncs it: tell it there's something to push.
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(`ekagram:${accountDatabaseName(userId)}`)
      channel.postMessage({ type: 'changed' })
      channel.close()
    }
    await local.transaction('rw', [local.tasks, local.projects, local.sessions, local.filters, local.settings], () =>
      Promise.all([
        local.tasks.clear(),
        local.projects.clear(),
        local.sessions.clear(),
        local.filters.clear(),
        local.settings.clear()
      ])
    )
  } finally {
    local.close()
    account.close()
  }
}

async function keepSeparate(userId: string): Promise<void> {
  const local = openLocalDatabase()
  try {
    await local.kv.put({ key: `decided:${userId}`, value: true })
  } finally {
    local.close()
  }
}

export function AccountApp({ user }: { user: SessionUser }) {
  const { t } = useTranslation()
  const [step, setStep] = useState<'checking' | { ask: number } | 'open'>('checking')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    pendingLocalData(user.id)
      .then((count) => !cancelled && setStep(count > 0 ? { ask: count } : 'open'))
      .catch(() => !cancelled && setStep('open'))
    return () => {
      cancelled = true
    }
  }, [user.id])

  const choose = async (add: boolean) => {
    setBusy(true)
    setFailed(false)
    try {
      if (add) await addLocalDataToAccount(user.id)
      else await keepSeparate(user.id)
      setStep('open')
    } catch (err) {
      console.error('Could not move local data into the account', err)
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  if (step === 'checking') return <div className="app-loading" aria-busy="true" />
  if (step !== 'open') {
    return (
      <AuthLayout title={t('web.adopt.title')}>
        <p className="auth-text">{t('web.adopt.message', { count: step.ask, email: user.email })}</p>
        {failed && <Notice kind="error">{t('web.adopt.failed')}</Notice>}
        <div className="auth-form">
          <button className="auth-submit" type="button" disabled={busy} onClick={() => void choose(true)}>
            {busy ? t('account.working') : t('web.adopt.add')}
          </button>
          <button
            className="auth-submit auth-secondary"
            type="button"
            disabled={busy}
            onClick={() => void choose(false)}
          >
            {t('web.adopt.keep')}
          </button>
        </div>
      </AuthLayout>
    )
  }
  return <SignedInApp user={user} />
}

function SignedInApp({ user }: { user: SessionUser }) {
  const { t } = useTranslation()
  const open = useCallback(() => platformFor(user), [user])
  const state = useAppPlatform(`account:${user.id}`, open)

  if (state === 'failed') {
    return (
      <AuthLayout title={t('web.local.unavailableTitle')}>
        <Notice kind="error">{t('web.account.unavailable')}</Notice>
      </AuthLayout>
    )
  }
  if (state === 'opening') return <div className="app-loading" aria-busy="true" />
  return (
    <div className="web-local">
      <App />
      <FocusOverlay />
    </div>
  )
}

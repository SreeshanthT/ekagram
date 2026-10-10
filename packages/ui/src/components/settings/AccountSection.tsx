import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { AccountFailure, AccountStatus, DeviceSyncStatus, FirstSyncChoice } from '@ekagram/contract'
import { PASSWORD_MIN_LENGTH } from '@ekagram/contract/constants'
import { DEVICE_IDLE_DAYS } from '@ekagram/contract/limits'
import { platform } from '../../platform'
import { useAccountStore } from '../../state/accountStore'
import { Button } from '../shared/Button'
import { ConfirmDialog } from '../shared/ConfirmDialog'
import { AccountManagement } from './AccountManagement'
import { PlanCard } from './PlanCard'
import { CalendarSyncCard } from './CalendarSyncCard'
import { AiAssistantCard } from './AiAssistantCard'

type Mode = 'signIn' | 'signUp'

/** "Synced 5 minutes ago", "3 changes waiting", "Offline - changes sync when you're back", ... */
function syncSummary(
  sync: DeviceSyncStatus,
  deviceLimit: number | null,
  t: (key: string, options?: Record<string, unknown>) => string
) {
  // Upload progress while it's moving; a problem (error, offline, expired session) says so instead.
  if (sync.upload && (sync.state === 'syncing' || sync.state === 'idle')) {
    return t('account.status.uploading', {
      done: (sync.upload.total - sync.upload.remaining).toLocaleString(),
      total: sync.upload.total.toLocaleString()
    })
  }
  if (sync.state === 'syncing') return t('account.status.syncing')
  if (sync.state === 'offline') {
    return sync.pending > 0 ? t('account.status.offline', { count: sync.pending }) : t('account.status.offlineIdle')
  }
  if (sync.state === 'error') return t('account.status.error', { error: sync.error ?? '' })
  if (sync.state === 'unauthorized') return t('account.status.unauthorized')
  if (sync.state === 'deviceLimit') {
    // A browser is "this browser", not "this computer".
    const browser = platform.capabilities.browser
    if (deviceLimit === null) {
      return t(browser ? 'account.status.deviceLimitUnknownBrowser' : 'account.status.deviceLimitUnknown', {
        days: DEVICE_IDLE_DAYS
      })
    }
    return t(browser ? 'account.status.deviceLimitBrowser' : 'account.status.deviceLimit', {
      count: deviceLimit,
      days: DEVICE_IDLE_DAYS
    })
  }
  if (sync.pending > 0) return t('account.status.pending', { count: sync.pending })
  if (!sync.lastSyncedAt) return t('account.status.notYet')
  const minutes = Math.floor((Date.now() - Date.parse(sync.lastSyncedAt)) / 60_000)
  return minutes < 1 ? t('account.status.justNow') : t('account.status.syncedAgo', { count: minutes })
}

const deviceLimitOf = (status: AccountStatus) => {
  const limit = status.plan?.entitlements?.limits['devices.synced']
  return typeof limit === 'number' ? limit : null
}

/** Settings → Account: sign in to sync across devices, or keep everything on this computer. */
export function AccountSection() {
  const { t } = useTranslation()
  const status = useAccountStore((s) => s.status)
  const connect = useAccountStore((s) => s.connect)
  const signIn = useAccountStore((s) => s.signIn)
  const signUp = useAccountStore((s) => s.signUp)
  const signOut = useAccountStore((s) => s.signOut)
  const syncNow = useAccountStore((s) => s.syncNow)
  const completeSignIn = useAccountStore((s) => s.completeSignIn)
  const providers = useAccountStore((s) => s.providers)
  const signInWithGoogle = useAccountStore((s) => s.signInWithGoogle)
  const cancelGoogleSignIn = useAccountStore((s) => s.cancelGoogleSignIn)
  const [googleAvailable, setGoogleAvailable] = useState(false)
  /** Waiting for the browser to come back from Google. */
  const [inBrowser, setInBrowser] = useState(false)
  const cancelSignIn = useAccountStore((s) => s.cancelSignIn)

  const [mode, setMode] = useState<Mode>('signIn')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null)
  const [confirmingSignOut, setConfirmingSignOut] = useState(false)
  const [, setTick] = useState(0)

  useEffect(() => connect(), [connect])
  useEffect(() => {
    providers()
      .then((p) => setGoogleAvailable(p.google))
      .catch(() => setGoogleAvailable(false))
  }, [providers])
  // Keeps "Synced 3 minutes ago" current.
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 30_000)
    return () => clearInterval(timer)
  }, [])

  const user = status.user
  const sync = status.sync
  /** Signed in on the server; waiting for what to do with this computer's data. Held by the platform,
   *  so it survives leaving Settings and shows in every window. */
  const choice = status.choice
  // Signing in again after the session expired: start from the account's email.
  const userEmail = user?.email
  useEffect(() => {
    if (userEmail) setEmail(userEmail)
  }, [userEmail])
  const needsSignIn = !user || sync?.state === 'unauthorized'

  const failure = (reason: AccountFailure) => setMessage({ kind: 'error', text: t(`account.errors.${reason}`) })

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setMessage(null)
    try {
      if (mode === 'signUp') {
        const result = await signUp({ name: name.trim(), email: email.trim(), password })
        if (!result.ok) return failure(result.reason)
        setMode('signIn')
        setMessage({ kind: 'info', text: t('account.verificationSent', { email: email.trim() }) })
      } else {
        const result = await signIn({ email: email.trim(), password })
        // Kept after a failure, so retrying after a network blip doesn't mean retyping it.
        if (!result.ok) return failure(result.reason)
        setPassword('')
      }
    } catch (err) {
      console.error('Account request failed', err)
      failure('unavailable')
    } finally {
      setBusy(false)
    }
  }

  const google = async () => {
    setMessage(null)
    setInBrowser(true)
    try {
      const result = await signInWithGoogle()
      if (!result.ok) failure(result.reason)
    } catch (err) {
      console.error('Google sign-in failed', err)
      failure('unavailable')
    } finally {
      setInBrowser(false)
    }
  }

  const choose = async (picked: FirstSyncChoice) => {
    setBusy(true)
    setMessage(null)
    try {
      const result = await completeSignIn(picked)
      if (!result.ok) return failure(result.reason)
      setMessage({ kind: 'info', text: t('account.choice.backedUp', { path: result.backupPath }) })
    } catch (err) {
      console.error('Completing sign-in failed', err)
      failure('unavailable')
    } finally {
      setBusy(false)
    }
  }

  const cancelChoice = () => {
    setMessage(null)
    void cancelSignIn()
  }

  return (
    <>
      <section className="settings-section">
        <h2>{t('account.title')}</h2>

        {user && (
          <>
            <p className="settings-data-hint">{t('account.signedInAs', { email: user.email })}</p>
            {sync && (
              <p className={`account-sync-status account-sync-${sync.state}`} role="status">
                {syncSummary(sync, deviceLimitOf(status), t)}
              </p>
            )}
            {sync?.upload && (
              <progress
                className="account-upload-progress"
                max={sync.upload.total}
                value={sync.upload.total - sync.upload.remaining}
                aria-label={t('account.status.uploadLabel')}
              />
            )}
            {!needsSignIn && (
              <div className="settings-data-actions">
                <Button variant="secondary" onClick={() => void syncNow()} disabled={sync?.state === 'syncing'}>
                  {t('account.syncNow')}
                </Button>
                <Button variant="ghost" onClick={() => setConfirmingSignOut(true)}>
                  {t('account.signOut')}
                </Button>
              </div>
            )}
          </>
        )}

        {choice && (
          <div className="account-choice" role="group" aria-labelledby="account-choice-title">
            <h3 id="account-choice-title">{t('account.choice.title')}</h3>
            <p className="settings-data-hint">{t('account.choice.message', { count: choice.localRecords })}</p>
            {choice.fromAccount && (
              <p className="settings-data-hint">
                {choice.fromAccount.sameEmail
                  ? t('account.choice.fromEarlier', { email: choice.fromAccount.email })
                  : choice.fromAccount.email
                    ? t('account.choice.from', { email: choice.fromAccount.email })
                    : t('account.choice.fromUnknown')}
              </p>
            )}
            {/* The person's decision: neither is suggested (#241). */}
            <div className="settings-data-actions">
              <Button variant="secondary" onClick={() => void choose('merge')} disabled={busy}>
                {t('account.choice.merge')}
              </Button>
              <Button variant="secondary" onClick={() => void choose('replace')} disabled={busy}>
                {t('account.choice.replace')}
              </Button>
              <Button variant="ghost" onClick={cancelChoice} disabled={busy}>
                {t('common.cancel')}
              </Button>
            </div>
            <p className="account-form-note">{t('account.choice.backupNote')}</p>
          </div>
        )}

        {needsSignIn && !choice && inBrowser && (
          <div className="account-form">
            <p className="settings-data-hint" role="status">
              {t('account.google.waiting')}
            </p>
            <div className="settings-data-actions">
              <Button variant="ghost" onClick={() => void cancelGoogleSignIn()}>
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        )}

        {needsSignIn && !choice && !inBrowser && (
          <form className="account-form" onSubmit={submit}>
            {!user && <p className="settings-data-hint">{t('account.hint')}</p>}
            {googleAvailable && mode === 'signIn' && (
              <>
                <Button variant="secondary" type="button" onClick={() => void google()} disabled={busy}>
                  {t('account.google.continue')}
                </Button>
                <p className="account-form-note">{t('account.google.or')}</p>
              </>
            )}
            {mode === 'signUp' && (
              <label>
                {t('account.name')}
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="name"
                  required
                  maxLength={100}
                />
              </label>
            )}
            <label>
              {t('account.email')}
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                required
              />
            </label>
            <label>
              {t('account.password')}
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === 'signUp' ? 'new-password' : 'current-password'}
                minLength={mode === 'signUp' ? PASSWORD_MIN_LENGTH : 1}
                required
              />
            </label>
            {mode === 'signUp' && (
              <p className="account-form-note">{t('account.passwordRule', { count: PASSWORD_MIN_LENGTH })}</p>
            )}
            <div className="settings-data-actions">
              <Button variant="primary" type="submit" disabled={busy}>
                {busy ? t('account.working') : mode === 'signUp' ? t('account.createAccount') : t('account.signIn')}
              </Button>
              {!user && (
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => {
                    setMode(mode === 'signIn' ? 'signUp' : 'signIn')
                    setMessage(null)
                  }}
                >
                  {mode === 'signIn' ? t('account.needAccount') : t('account.haveAccount')}
                </Button>
              )}
              {user && (
                <Button variant="ghost" type="button" onClick={() => setConfirmingSignOut(true)}>
                  {t('account.signOut')}
                </Button>
              )}
            </div>
          </form>
        )}

        {message && (
          <p className={message.kind === 'error' ? 'account-form-error' : 'settings-data-status'} role="alert">
            {message.text}
          </p>
        )}

        {confirmingSignOut && (
          <ConfirmDialog
            title={t('account.signOutConfirm.title')}
            message={t(
              platform.capabilities.signOutKeepsData
                ? 'account.signOutConfirm.message'
                : 'account.signOutConfirm.messageRemoves'
            )}
            confirmLabel={t('account.signOut')}
            onConfirm={() => {
              setConfirmingSignOut(false)
              // A platform that signs out on the server first reports a failure (offline, say).
              signOut().catch((err: unknown) =>
                failure(err instanceof Error && err.message === 'offline' ? 'offline' : 'unavailable')
              )
            }}
            onCancel={() => setConfirmingSignOut(false)}
          />
        )}
      </section>
      {/* Signed in: the plan, Google Calendar and the account's data, each a card of its own. */}
      {user && !needsSignIn && (
        <>
          <PlanCard />
          <CalendarSyncCard />
          <AiAssistantCard />
          <AccountManagement />
        </>
      )}
    </>
  )
}

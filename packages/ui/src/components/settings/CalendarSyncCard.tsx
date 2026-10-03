import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AccountFailure, CalendarConnection } from '@ekagram/contract'
import { platform } from '../../platform'
import { Button } from '../shared/Button'
import { ConfirmDialog } from '../shared/ConfirmDialog'
import { claimCalendarReturn } from './calendarReturn'

/** Google Calendar sync (#146) in Settings → Account: connect, see how it's going, disconnect. */
export function CalendarSyncCard() {
  const { t, i18n } = useTranslation()
  const [connection, setConnection] = useState<CalendarConnection | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(() => {
    const outcome = claimCalendarReturn()
    if (!outcome) return null
    return { kind: outcome === 'connected' ? 'info' : 'error', text: t(`calendarSync.outcome.${outcome}`) }
  })
  const [confirming, setConfirming] = useState(false)

  const failure = useCallback(
    (reason: AccountFailure) => setMessage({ kind: 'error', text: t(`account.errors.${reason}`) }),
    [t]
  )

  const load = useCallback(async () => {
    const result = await platform.account.calendar()
    if (result.ok) setConnection(result.connection)
  }, [])

  // Again whenever the app comes back to the front: connecting happens in the browser.
  useEffect(() => {
    void load()
    const onFocus = () => void load()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [load])

  if (!connection?.available) return null

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setMessage(null)
    try {
      await action()
    } catch (err) {
      console.error('Google Calendar action failed', err)
      failure('unavailable')
    } finally {
      setBusy(false)
    }
  }

  const connect = () =>
    run(async () => {
      const result = await platform.account.connectCalendar()
      if (!result.ok) return failure(result.reason)
      // The desktop continues in the browser; the web app has left this page.
      setMessage({ kind: 'info', text: t('calendarSync.continueInBrowser') })
    })

  const formatTime = (iso: string) =>
    new Date(iso).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' })

  return (
    <div className="account-manage calendar-sync">
      <h3>{t('calendarSync.title')}</h3>
      {!connection.connected ? (
        <>
          <p className="settings-data-hint">{t('calendarSync.hint')}</p>
          <div className="settings-data-actions">
            <Button variant="secondary" disabled={busy} onClick={connect}>
              {t('calendarSync.connect')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="settings-data-hint">
            {connection.email
              ? t('calendarSync.connectedAs', { email: connection.email })
              : t('calendarSync.connected')}
          </p>
          {connection.status === 'reauth' ? (
            <p className="account-form-error" role="status">
              {t('calendarSync.reauth')}
            </p>
          ) : connection.status === 'error' && connection.lastError ? (
            <p className="account-form-error" role="status">
              {t('calendarSync.failing', { error: connection.lastError })}
            </p>
          ) : (
            <p className="settings-data-hint" role="status">
              {connection.lastSyncedAt
                ? t('calendarSync.lastSynced', { time: formatTime(connection.lastSyncedAt) })
                : t('calendarSync.notSyncedYet')}
            </p>
          )}
          {connection.skipped > 0 && (
            <p className="settings-data-hint">{t('calendarSync.skipped', { count: connection.skipped })}</p>
          )}
          <div className="settings-data-actions">
            {connection.status === 'reauth' && (
              <Button variant="primary" disabled={busy} onClick={connect}>
                {t('calendarSync.reconnect')}
              </Button>
            )}
            <Button variant="ghost" disabled={busy} onClick={() => setConfirming(true)}>
              {t('calendarSync.disconnect')}
            </Button>
          </div>
        </>
      )}

      {message && (
        <p className={message.kind === 'error' ? 'account-form-error' : 'settings-data-status'} role="alert">
          {message.text}
        </p>
      )}

      {confirming && (
        <ConfirmDialog
          title={t('calendarSync.disconnectConfirm.title')}
          message={t('calendarSync.disconnectConfirm.message')}
          confirmLabel={t('calendarSync.disconnect')}
          onConfirm={() => {
            setConfirming(false)
            void run(async () => {
              const result = await platform.account.disconnectCalendar()
              if (!result.ok) return failure(result.reason)
              await load()
            })
          }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </div>
  )
}

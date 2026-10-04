import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AccountFailure, CalendarConnection, CalendarConnectResult } from '@ekagram/contract'
import { platform } from '../../platform'
import { Button } from '../shared/Button'
import { ConfirmDialog } from '../shared/ConfirmDialog'
import { claimCalendarReturn } from './calendarReturn'

type Message = { kind: 'error' | 'info'; text: string }

/** Google Calendar sync (#146) in Settings → Account: connect, see how it's going, disconnect. */
export function CalendarSyncCard() {
  const { t, i18n } = useTranslation()
  const [connection, setConnection] = useState<CalendarConnection | null>(null)
  const [busy, setBusy] = useState(false)
  /** Waiting for Google's answer in the browser (desktop). */
  const [waiting, setWaiting] = useState(false)
  const [message, setMessage] = useState<Message | null>(null)
  const [confirming, setConfirming] = useState(false)

  const failure = useCallback(
    (reason: AccountFailure) => setMessage({ kind: 'error', text: t(`account.errors.${reason}`) }),
    [t]
  )

  const load = useCallback(async () => {
    const result = await platform.account.calendar()
    if (result.ok) setConnection(result.connection)
  }, [])

  /** Says how connecting went, and shows the connection as it is now. */
  const report = useCallback(
    async (result: CalendarConnectResult) => {
      if (!result.ok) failure(result.reason)
      else if (result.outcome !== 'redirected') {
        setMessage({
          kind: result.outcome === 'connected' ? 'info' : 'error',
          text: t(`calendarSync.outcome.${result.outcome}`)
        })
      }
      await load()
    },
    [failure, load, t]
  )

  // Back from Google's page (web): finish with its answer, once.
  const returned = useRef(claimCalendarReturn())
  useEffect(() => {
    const back = returned.current
    returned.current = null
    if (!back) {
      void load()
    } else if ('outcome' in back) {
      void report({ ok: true, outcome: back.outcome })
    } else if (platform.account.finishCalendar) {
      setBusy(true)
      void platform.account
        .finishCalendar(back.finish.state, back.finish.code)
        .then(report)
        .finally(() => setBusy(false))
    }
  }, [load, report])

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
      setWaiting(true)
      try {
        await report(await platform.account.connectCalendar())
      } finally {
        setWaiting(false)
      }
    })

  const formatTime = (iso: string) =>
    new Date(iso).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' })

  return (
    <section className="settings-section account-manage calendar-sync">
      <h3>{t('calendarSync.title')}</h3>
      {waiting ? (
        <>
          <p className="settings-data-hint" role="status">
            {t('calendarSync.continueInBrowser')}
          </p>
          <div className="settings-data-actions">
            <Button variant="ghost" onClick={() => void platform.account.cancelConnectCalendar()}>
              {t('common.cancel')}
            </Button>
          </div>
        </>
      ) : !connection.connected ? (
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
            {connection.status === 'reauth' ? (
              <Button variant="primary" disabled={busy} onClick={connect}>
                {t('calendarSync.reconnect')}
              </Button>
            ) : (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const result = await platform.account.syncCalendar()
                    if (!result.ok) return failure(result.reason)
                    setMessage({ kind: 'info', text: t('calendarSync.syncSoon') })
                  })
                }
              >
                {t('calendarSync.syncNow')}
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
    </section>
  )
}

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AccountFailure, DeviceSession } from '@ekagram/contract'
import { ACCOUNT_DELETION_GRACE_DAYS } from '@ekagram/contract/constants'
import { platform } from '../../platform'
import { useAccountStore } from '../../state/accountStore'
import { Button } from '../shared/Button'
import { ConfirmDialog } from '../shared/ConfirmDialog'

/** A readable name for a session from its user agent: "Desktop app", "Chrome on Windows", ... */
export function describeDevice(
  userAgent: string | null,
  t: (key: string, options?: Record<string, unknown>) => string
) {
  if (!userAgent) return t('account.manage.unknownDevice')
  // The desktop app signs in from its main process (Node's fetch), which reports itself as such.
  if (/^node$|undici|electron|^ekagram desktop$/i.test(userAgent)) return t('account.manage.desktopApp')
  const browser = /edg\//i.test(userAgent)
    ? 'Edge'
    : /firefox\//i.test(userAgent)
      ? 'Firefox'
      : /chrome\//i.test(userAgent)
        ? 'Chrome'
        : /safari\//i.test(userAgent)
          ? 'Safari'
          : null
  const os = /windows/i.test(userAgent)
    ? 'Windows'
    : /android/i.test(userAgent)
      ? 'Android'
      : /iphone|ipad/i.test(userAgent)
        ? 'iOS'
        : /mac os/i.test(userAgent)
          ? 'macOS'
          : /linux/i.test(userAgent)
            ? 'Linux'
            : null
  if (browser && os) return t('account.manage.browserOn', { browser, os })
  return browser ?? os ?? t('account.manage.unknownDevice')
}

/** Settings → Account, signed in: export your data, see and sign out devices, delete the account. */
export function AccountManagement() {
  const { t, i18n } = useTranslation()
  // In the app's language, like the text around it (not the OS locale).
  const formatDate = (iso: string) => new Date(iso).toLocaleDateString(i18n.language, { dateStyle: 'medium' })
  const refresh = useAccountStore((s) => s.refresh)
  // A deletion scheduled (or cancelled) on another device shows when Settings opens.
  useEffect(() => {
    void refresh()
  }, [refresh])
  const deletionScheduledFor = useAccountStore((s) => s.status.user?.deletionScheduledFor ?? null)
  const exportData = useAccountStore((s) => s.exportData)
  const listDevices = useAccountStore((s) => s.listDevices)
  const revokeDevice = useAccountStore((s) => s.revokeDevice)
  const requestDeletion = useAccountStore((s) => s.requestDeletion)
  const cancelDeletion = useAccountStore((s) => s.cancelDeletion)

  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null)
  const [devices, setDevices] = useState<DeviceSession[] | null>(null)
  const [confirmingDeletion, setConfirmingDeletion] = useState(false)

  const failure = (reason: AccountFailure) => setMessage({ kind: 'error', text: t(`account.errors.${reason}`) })

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setMessage(null)
    try {
      await action()
    } catch (err) {
      console.error('Account action failed', err)
      failure('unavailable')
    } finally {
      setBusy(false)
    }
  }

  const loadDevices = () =>
    run(async () => {
      const result = await listDevices()
      if (!result.ok) return failure(result.reason)
      setDevices(result.devices)
    })

  return (
    <section className="settings-section account-manage">
      <h3>{t('account.manage.yourData')}</h3>
      <p className="settings-data-hint">{t('account.manage.exportHint')}</p>
      <div className="settings-data-actions">
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() =>
            run(async () => {
              const result = await exportData()
              if (result.success && result.paths?.[0]) {
                setMessage({ kind: 'info', text: t('account.manage.exported', { path: result.paths[0] }) })
              } else if (result.error) {
                failure(result.error as AccountFailure)
              }
            })
          }
        >
          {t('account.manage.export')}
        </Button>
      </div>

      <h3>{t('account.manage.devices')}</h3>
      {devices === null ? (
        <div className="settings-data-actions">
          <Button variant="secondary" disabled={busy} onClick={loadDevices}>
            {t('account.manage.showDevices')}
          </Button>
        </div>
      ) : (
        <ul className="account-devices">
          {devices.map((device) => (
            <li key={device.id}>
              <span>
                <strong>{describeDevice(device.userAgent, t)}</strong>
                {device.current && <span className="account-device-tag">{t('account.manage.thisDevice')}</span>}
                {device.impersonated && <span className="account-device-tag">{t('account.manage.support')}</span>}
                <br />
                <small>{t('account.manage.lastActive', { date: formatDate(device.lastActiveAt) })}</small>
              </span>
              {!device.current && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      const result = await revokeDevice(device.id)
                      if (!result.ok) return failure(result.reason)
                      setDevices((list) => list?.filter((d) => d.id !== device.id) ?? null)
                    })
                  }
                >
                  {t('account.manage.signOutDevice')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      <h3>{t('account.manage.deleteTitle')}</h3>
      {deletionScheduledFor ? (
        <>
          <p className="account-form-error" role="status">
            {t('account.manage.deletionScheduled', { date: formatDate(deletionScheduledFor) })}
          </p>
          <div className="settings-data-actions">
            <Button
              variant="primary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const result = await cancelDeletion()
                  if (!result.ok) failure(result.reason)
                })
              }
            >
              {t('account.manage.cancelDeletion')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="settings-data-hint">
            {t(
              platform.capabilities.signOutKeepsData ? 'account.manage.deleteHint' : 'account.manage.deleteHintRemoves',
              { count: ACCOUNT_DELETION_GRACE_DAYS }
            )}
          </p>
          <div className="settings-data-actions">
            <Button
              variant="ghost"
              className="account-danger"
              disabled={busy}
              onClick={() => setConfirmingDeletion(true)}
            >
              {t('account.manage.deleteAccount')}
            </Button>
          </div>
        </>
      )}

      {message && (
        <p className={message.kind === 'error' ? 'account-form-error' : 'settings-data-status'} role="alert">
          {message.text}
        </p>
      )}

      {confirmingDeletion && (
        <ConfirmDialog
          title={t('account.manage.deleteConfirm.title')}
          message={t('account.manage.deleteConfirm.message', { count: ACCOUNT_DELETION_GRACE_DAYS })}
          confirmLabel={t('account.manage.deleteAccount')}
          onConfirm={() => {
            setConfirmingDeletion(false)
            void run(async () => {
              const result = await requestDeletion()
              if (!result.ok) failure(result.reason)
            })
          }}
          onCancel={() => setConfirmingDeletion(false)}
        />
      )}
    </section>
  )
}

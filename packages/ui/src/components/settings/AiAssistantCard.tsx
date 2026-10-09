import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAiStore } from '../../state/aiStore'
import { platform } from '../../platform'
import { useToastStore } from '../../state/toastStore'
import { Button } from '../shared/Button'
import { AiQuota } from '../ai/AiQuota'
import { ConfirmDialog } from '../shared/ConfirmDialog'

/** Settings → Account: whether the AI assistant is on for the account, where content goes, and turning
 *  it on (through the consent dialog) or off (#151). */
export function AiAssistantCard() {
  const { t } = useTranslation()
  const status = useAiStore((s) => s.status)
  const load = useAiStore((s) => s.load)
  const ensureConsent = useAiStore((s) => s.ensureConsent)
  const withdraw = useAiStore((s) => s.withdraw)
  const failure = useAiStore((s) => s.failure)
  const [busy, setBusy] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [cleared, setCleared] = useState(false)

  useEffect(() => {
    void load()
  }, [load])

  if (!status) {
    if (!failure) return null
    return (
      <section className="settings-section ai-assistant">
        <h2>{t('ai.settings.title')}</h2>
        <p className="account-form-error" role="alert">
          {t(`account.errors.${failure}`)}
        </p>
        <div className="settings-data-actions">
          <Button variant="secondary" onClick={() => void load()}>
            {t('ai.settings.retry')}
          </Button>
        </div>
      </section>
    )
  }

  return (
    <section className="settings-section ai-assistant">
      <h2>{t('ai.settings.title')}</h2>
      {!status.available ? (
        <p className="settings-data-hint">{t('ai.settings.unavailable')}</p>
      ) : (
        <>
          <AiQuota />
          <p className="settings-data-hint" role="status">
            {status.consented
              ? t('ai.settings.on', { where: status.processors.map((p) => p.name).join(', ') })
              : t('ai.settings.off')}
          </p>
          <div className="settings-data-actions">
            {status.consented ? (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  await withdraw()
                  setBusy(false)
                }}
              >
                {t('ai.settings.turnOff')}
              </Button>
            ) : (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  await ensureConsent()
                  setBusy(false)
                }}
              >
                {t('ai.settings.turnOn')}
              </Button>
            )}
          </div>
        </>
      )}
      {/* Even with AI off now: conversations kept from before can still be deleted. */}
      <div className="settings-data-actions">
        <Button variant="ghost" disabled={busy} onClick={() => setConfirmClear(true)}>
          {t('ai.settings.clearChats')}
        </Button>
        {cleared && (
          <span className="settings-data-hint" role="status">
            {t('ai.settings.chatsCleared')}
          </span>
        )}
      </div>
      {confirmClear && (
        <ConfirmDialog
          title={t('ai.settings.clearChatsTitle')}
          message={t('ai.settings.clearChatsMessage')}
          confirmLabel={t('ai.settings.clearChats')}
          onCancel={() => setConfirmClear(false)}
          onConfirm={async () => {
            setConfirmClear(false)
            setBusy(true)
            const result = await platform.ai.clearAllChats()
            setBusy(false)
            if (result.ok) setCleared(true)
            else useToastStore.getState().pushError(t(`account.errors.${result.reason}`))
          }}
        />
      )}
    </section>
  )
}

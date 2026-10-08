import { useTranslation } from 'react-i18next'
import type { AiProcessor } from '@ekagram/contract'
import { useModalDialog } from '../../hooks/useModalDialog'
import { useAiStore } from '../../state/aiStore'
import '../shared/confirmDialog.css'
import './ai.css'

/** Asks before AI is first used (#151): what's sent, where to, and what not to send. Rendered by the
 *  App whenever a feature is waiting on the answer (useAiStore().ensureConsent). */
/** A stable empty list (a fresh [] from a selector would re-render without end). */
const NONE: AiProcessor[] = []

export function AiConsentHost() {
  const asking = useAiStore((s) => s.asking)
  const processors = useAiStore((s) => s.status?.processors ?? NONE)
  const saving = useAiStore((s) => s.saving)
  const answer = useAiStore((s) => s.answer)
  if (!asking) return null
  return <AiConsentDialog processors={processors} saving={saving} onAnswer={(agreed) => void answer(agreed)} />
}

export function AiConsentDialog({
  processors,
  saving,
  onAnswer
}: {
  processors: AiProcessor[]
  /** The answer is being saved: nothing (Escape, the backdrop, Not now) can change it meanwhile. */
  saving: boolean
  onAnswer: (agreed: boolean) => void
}) {
  const { t } = useTranslation()
  const decline = () => {
    if (!saving) onAnswer(false)
  }
  const panelRef = useModalDialog<HTMLDivElement>(decline)
  const hosted = processors.filter((p) => p.hosted)

  return (
    <div className="confirm-dialog-overlay" onClick={decline}>
      <div
        ref={panelRef}
        className="confirm-dialog ai-consent"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-consent-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="ai-consent-title">{t('ai.consent.title')}</h2>
        <p>{t('ai.consent.what')}</p>
        <ul className="ai-consent-processors">
          {processors.map((p) => (
            <li key={p.id}>
              <strong>{p.name}</strong> — {t(p.hosted ? 'ai.consent.hosted' : 'ai.consent.own')}
            </li>
          ))}
        </ul>
        {hosted.length > 0 && <p>{t('ai.consent.thirdParty')}</p>}
        <p className="ai-consent-pii">{t('ai.consent.pii')}</p>
        <p>{t('ai.consent.control')}</p>
        <div className="confirm-dialog-actions">
          <button className="confirm-dialog-cancel" disabled={saving} onClick={decline}>
            {t('ai.consent.notNow')}
          </button>
          <button className="confirm-dialog-confirm" disabled={saving} onClick={() => onAnswer(true)}>
            {t('ai.consent.agree')}
          </button>
        </div>
      </div>
    </div>
  )
}

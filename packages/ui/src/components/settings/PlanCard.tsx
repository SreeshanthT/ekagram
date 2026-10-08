import { useTranslation } from 'react-i18next'
import type { LimitKey } from '@ekagram/contract'
import { useAccountStore } from '../../state/accountStore'
import { Button } from '../shared/Button'

/** The limits worth showing with their use (what the server counts and enforces today), and their
 *  labels under account.plan.limits. */
const SHOWN: [LimitKey, string][] = [
  ['projects.active', 'projects'],
  ['tasks.active', 'tasks'],
  ['savedFilters.active', 'savedFilters'],
  ['notes.active', 'notes'],
  ['devices.synced', 'devices'],
  ['ai.requestsPerMonth', 'ai']
]

/** Settings → Account, signed in: the plan, how much of each limit is used, and what's held back. */
export function PlanCard() {
  const { t, i18n } = useTranslation()
  const plan = useAccountStore((s) => s.status.plan)
  if (!plan) return null
  const entitlements = plan.entitlements

  return (
    <section className="settings-section account-plan">
      {/* Unknown until the first answer (or offline after a restart): no plan name, no upgrade offer. */}
      <h3>{entitlements ? t(`account.plan.name.${entitlements.plan}`) : t('account.plan.title')}</h3>
      {entitlements?.plan === 'pro' && entitlements.periodEnd && (
        <p className="settings-data-hint">
          {t('account.plan.until', {
            date: new Date(entitlements.periodEnd).toLocaleDateString(i18n.language, { dateStyle: 'medium' })
          })}
        </p>
      )}
      {entitlements && (
        <ul className="account-plan-usage">
          {SHOWN.map(([key, label]) => {
            const limit = entitlements.limits[key]
            if (typeof limit !== 'number') return null
            const used = entitlements.usage[key] ?? 0
            return (
              <li key={key} className={used >= limit ? 'account-plan-full' : undefined}>
                <span>{t(`account.plan.limits.${label}`)}</span>
                <span>{t('account.plan.usage', { used, limit })}</span>
                <meter
                  min={0}
                  max={limit}
                  value={Math.min(used, limit)}
                  aria-label={t(`account.plan.limits.${label}`)}
                />
              </li>
            )
          })}
        </ul>
      )}
      {plan.held > 0 && (
        <p className="account-plan-held" role="status">
          {t('account.plan.held', { count: plan.held })}
        </p>
      )}
      {entitlements?.plan === 'free' && (
        <div className="settings-data-actions">
          <Button variant="secondary" disabled>
            {t('account.plan.upgradeSoon')}
          </Button>
        </div>
      )}
    </section>
  )
}

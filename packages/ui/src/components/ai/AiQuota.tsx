import { useTranslation } from 'react-i18next'
import type { AiStatus } from '@ekagram/contract'
import { useAiStore } from '../../state/aiStore'
import './ai.css'

/** This month's AI requests on the plan (#152): how many are left, and when they're used up, that they
 *  renew next month (and, on Free, that Pro has more). Nothing when the plan has no limit. */
export function AiQuota() {
  const quota = useAiStore((s) => s.status?.quota)
  return quota ? <QuotaLine quota={quota} /> : null
}

export function QuotaLine({ quota }: { quota: AiStatus['quota'] }) {
  const { t } = useTranslation()
  if (quota.limit === null) return null
  const left = Math.max(0, quota.limit - quota.used)
  if (left > 0) {
    return (
      <p className="ai-quota">
        {t('ai.quota.left', { count: left, limit: quota.limit })}
        <meter className="ai-quota-meter" min={0} max={quota.limit} value={left} aria-hidden="true" />
      </p>
    )
  }
  return (
    <p className="ai-quota ai-quota-out" role="status">
      {t('ai.quota.out')} {quota.plan === 'free' && t('ai.quota.upgrade')}
    </p>
  )
}

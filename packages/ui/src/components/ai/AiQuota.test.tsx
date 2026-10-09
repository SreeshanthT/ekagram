import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import '../../i18n'
import { QuotaLine } from './AiQuota'

describe('the AI quota line', () => {
  it('says how many requests are left this month', () => {
    const html = renderToStaticMarkup(<QuotaLine quota={{ plan: 'free', used: 5, limit: 20 }} />)
    expect(html).toContain('15 of 20 AI requests left this month')
    expect(html).toContain('<meter')
  })

  it('says when they’re used up, and on Free that Pro has more', () => {
    const free = renderToStaticMarkup(<QuotaLine quota={{ plan: 'free', used: 20, limit: 20 }} />)
    expect(free).toContain('role="status"')
    expect(free).toContain('More come on the 1st.')
    expect(free).toContain('Pro')
    expect(renderToStaticMarkup(<QuotaLine quota={{ plan: 'pro', used: 500, limit: 500 }} />)).not.toContain('Pro,')
  })

  it('shows nothing without a limit', () => {
    expect(renderToStaticMarkup(<QuotaLine quota={{ plan: 'pro', used: 3, limit: null }} />)).toBe('')
  })
})

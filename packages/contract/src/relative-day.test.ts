import { describe, expect, it } from 'vitest'
import { resolveRelativeDay } from './relative-day'

// Friday 9 October 2026.
const today = '2026-10-09'

describe('days as people say them', () => {
  it.each([
    ['today', '2026-10-09'],
    ['Tomorrow', '2026-10-10'],
    ['monday', '2026-10-12'],
    ['next Monday', '2026-10-12'],
    ['this monday', '2026-10-12'],
    ['saturday', '2026-10-10'],
    // The same weekday as today means a week on.
    ['friday', '2026-10-16'],
    ['next friday', '2026-10-16'],
    ['in 3 days', '2026-10-12'],
    ['in 1 day', '2026-10-10'],
    ['in 2 weeks', '2026-10-23'],
    ['2026-12-25', '2026-12-25']
  ])('%s → %s', (phrase, date) => expect(resolveRelativeDay(phrase, today)).toBe(date))

  it('crosses months and years', () => {
    expect(resolveRelativeDay('tomorrow', '2026-12-31')).toBe('2027-01-01')
    expect(resolveRelativeDay('in 2 weeks', '2026-02-20')).toBe('2026-03-06')
  })

  it('takes nothing else', () => {
    for (const phrase of ['soon', 'next month', 'monday at 5', 'in a week', '']) {
      expect(resolveRelativeDay(phrase, today)).toBeNull()
    }
  })
})

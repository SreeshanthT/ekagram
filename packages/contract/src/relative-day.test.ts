import { describe, expect, it } from 'vitest'
import { parseClockTime, resolveRelativeDay } from './relative-day'

// Friday 9 October 2026.
const today = '2026-10-09'

describe('days as people say them', () => {
  it.each([
    ['today', '2026-10-09'],
    ['Tomorrow', '2026-10-10'],
    ['the day after tomorrow', '2026-10-11'],
    ['monday', '2026-10-12'],
    ['next Monday', '2026-10-12'],
    ['on Monday', '2026-10-12'],
    ['this mon', '2026-10-12'],
    ['saturday', '2026-10-10'],
    // The same weekday as today means a week on.
    ['friday', '2026-10-16'],
    ['next friday', '2026-10-16'],
    ['in 3 days', '2026-10-12'],
    ['in a day', '2026-10-10'],
    ['in 2 weeks', '2026-10-23'],
    ['in two weeks', '2026-10-23'],
    ['next week', '2026-10-16'],
    ['Oct 20', '2026-10-20'],
    ['October 20th', '2026-10-20'],
    ['20 oct', '2026-10-20'],
    ['20th of October', '2026-10-20'],
    ['by Dec 25', '2026-12-25'],
    // Gone by this year: next year's.
    ['March 3', '2027-03-03'],
    ['oct 9', '2026-10-09'],
    ['december 25, 2027', '2027-12-25'],
    ['2026-12-25', '2026-12-25']
  ])('%s → %s', (phrase, date) => expect(resolveRelativeDay(phrase, today)).toBe(date))

  it('crosses months and years', () => {
    expect(resolveRelativeDay('tomorrow', '2026-12-31')).toBe('2027-01-01')
    expect(resolveRelativeDay('in 2 weeks', '2026-02-20')).toBe('2026-03-06')
  })

  it('takes nothing else', () => {
    for (const phrase of [
      'soon',
      'next month',
      'monday at 5',
      'after the trip',
      'feb 30',
      'smarch 3',
      '2026-13-01',
      ''
    ]) {
      expect(resolveRelativeDay(phrase, today)).toBeNull()
    }
  })
})

describe('times as people write them', () => {
  it.each([
    ['17:30', '17:30'],
    ['9:05', '09:05'],
    ['5pm', '17:00'],
    ['5 PM', '17:00'],
    ['5:30 pm', '17:30'],
    ['12am', '00:00'],
    ['12pm', '12:00'],
    ['10.15 a.m.', '10:15'],
    ['at 9', '09:00'],
    ['noon', '12:00'],
    ['midnight', '00:00']
  ])('%s → %s', (phrase, time) => expect(parseClockTime(phrase)).toBe(time))

  it('takes nothing else', () => {
    for (const phrase of ['25:00', '13pm', '9:75', 'evening', '', '0930']) expect(parseClockTime(phrase)).toBeNull()
  })
})

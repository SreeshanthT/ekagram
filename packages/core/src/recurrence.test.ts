import { describe, expect, it } from 'vitest'
import { isRecurrenceFinished, nextRecurrenceDate } from './recurrence'

describe('nextRecurrenceDate', () => {
  it('adds one day for daily', () => {
    expect(nextRecurrenceDate('2026-01-14', { type: 'daily' })).toBe('2026-01-15')
  })

  it('adds seven days for weekly', () => {
    expect(nextRecurrenceDate('2026-01-14', { type: 'weekly' })).toBe('2026-01-21')
  })

  it('adds one calendar month for monthly, clamped to the target month’s last day', () => {
    expect(nextRecurrenceDate('2026-01-14', { type: 'monthly' })).toBe('2026-02-14')
    expect(nextRecurrenceDate('2026-01-31', { type: 'monthly' })).toBe('2026-02-28')
  })

  it('adds the given interval in days for custom', () => {
    expect(nextRecurrenceDate('2026-01-14', { type: 'custom', intervalDays: 10 })).toBe('2026-01-24')
  })

  it('defaults custom to a 1-day interval if intervalDays is missing', () => {
    expect(nextRecurrenceDate('2026-01-14', { type: 'custom' })).toBe('2026-01-15')
  })

  it('never produces a zero-or-negative interval for custom, even with a bad intervalDays', () => {
    expect(nextRecurrenceDate('2026-01-14', { type: 'custom', intervalDays: 0 })).toBe('2026-01-15')
    expect(nextRecurrenceDate('2026-01-14', { type: 'custom', intervalDays: -5 })).toBe('2026-01-15')
  })
})

describe('isRecurrenceFinished', () => {
  it('is false when the rule has no end date', () => {
    expect(isRecurrenceFinished('2026-06-01', { type: 'daily' })).toBe(false)
  })

  it('is false when the next occurrence falls on or before the end date', () => {
    expect(isRecurrenceFinished('2026-06-01', { type: 'daily', endDate: '2026-06-01' })).toBe(false)
    expect(isRecurrenceFinished('2026-05-31', { type: 'daily', endDate: '2026-06-01' })).toBe(false)
  })

  it('is true once the next occurrence would fall after the end date', () => {
    expect(isRecurrenceFinished('2026-06-02', { type: 'daily', endDate: '2026-06-01' })).toBe(true)
  })
})

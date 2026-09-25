import type { RecurrenceRule } from '@ekagram/contract'
import { addDaysToIso, addMonthsToIso } from './dateGroups'

/** The due date of a recurring task's next occurrence, anchored to `anchorIso`. */
export function nextRecurrenceDate(anchorIso: string, rule: RecurrenceRule): string {
  switch (rule.type) {
    case 'daily':
      return addDaysToIso(anchorIso, 1)
    case 'weekly':
      return addDaysToIso(anchorIso, 7)
    case 'monthly':
      return addMonthsToIso(anchorIso, 1)
    case 'custom':
      return addDaysToIso(anchorIso, Math.max(1, rule.intervalDays ?? 1))
  }
}

/** True once a computed next occurrence would fall after the rule's optional end date - in which
 *  case that occurrence should not be created and the series has run its course. */
export function isRecurrenceFinished(nextDueDateIso: string, rule: RecurrenceRule): boolean {
  return !!rule.endDate && nextDueDateIso > rule.endDate
}

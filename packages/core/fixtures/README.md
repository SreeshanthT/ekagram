# Golden fixtures

Input → expected-output cases for `@ekagram/core`. The TypeScript implementation is checked against them in CI (`src/fixtures.test.ts`), and other platforms replay the same files against their own port. The Android app vendors them for its parity tests (ekagram-android#5). CI publishes this folder as the `core-fixtures` artifact on every run.

Every file has the same envelope:

```json
{ "formatVersion": 1, "description": "…", "cases": { … } }
```

`formatVersion` changes only when the shape of a file changes, not when values change.

## Conventions

- **Dates** are ISO calendar dates, `YYYY-MM-DD`.
- **Date-times without an offset** (e.g. `now`, a session's `startedAt`) are **local wall-clock time**. Parse them as local date-times (Kotlin: `LocalDateTime.parse`), so results don't depend on the test machine's time zone.
- **Timer instants** are epoch milliseconds (`startEpochMs` + `at` seconds). Timer `startedAt` outputs are UTC ISO strings, as produced by `Date.prototype.toISOString`.
- Stats bucket **keys**: day = `YYYY-MM-DD`; week = first day of a rolling 7-day window ending today; month = `YYYY-MM`.

## Files

| File              | Covers                                                                                                                                                |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dates.json`      | `addDays`, `addMonths` (month-end clamping, leap years), `bucketForDueDate`, `isOverdue`, `sortTasks`                                                 |
| `recurrence.json` | `nextRecurrenceDate` for every rule type (including invalid custom intervals), `isRecurrenceFinished`                                                 |
| `stats.json`      | `bucketTotals` and `taskCompletionRate` per granularity, `pomodoroTotalsByProject`, current/best streaks, streak badges, all from one shared data set |
| `timer.json`      | Timer state-machine scenarios: a sequence of steps, each with the expected state, `isPhaseDue` and (for `complete`) the phase transition              |

### Replaying `timer.json`

For each scenario, create a machine with `settings`, then for each step in order:

1. `now = startEpochMs + at * 1000`
2. Apply the action: `start(taskId)`, `pause`, `resume`, `complete` (→ transition), `reset`, `settings` (merge into the current settings, applied from the next transition), or `check` (no-op).
3. Assert `expectedTransition` (if present), `isPhaseDue(now) == expectedDue`, and `getState(now) == expectedState`.

## Updating

The files are generated from the cases in `src/fixtures.test.ts`. After an intentional behaviour change:

```bash
npm run fixtures:update -w @ekagram/core
```

Review the JSON diff: it is the behaviour change every other platform has to match. Then commit it.

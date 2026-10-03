// Edits shown before the platform has saved them (optimistic updates), for the stores of records that
// change often (notes, events). A saved copy answering an older edit, or a load read before an edit was
// saved, must not undo a newer edit already on screen.

export interface EditTracker {
  /** An edit to a record is starting: its number, to check with isLatest when its answer comes. */
  begin(id: string): number
  /** Whether no newer edit to the record has begun since `edit`. */
  isLatest(id: string, edit: number): boolean
  /** An edit's answer arrived (saved or failed). */
  end(id: string): void
  /** Whether the record has edits still on their way (a load keeps the copy shown). */
  inFlight(id: string): boolean
}

export function createEditTracker(): EditTracker {
  const latest = new Map<string, number>()
  const pending = new Map<string, number>()
  return {
    begin(id) {
      const edit = (latest.get(id) ?? 0) + 1
      latest.set(id, edit)
      pending.set(id, (pending.get(id) ?? 0) + 1)
      return edit
    },
    isLatest: (id, edit) => latest.get(id) === edit,
    end(id) {
      const left = (pending.get(id) ?? 1) - 1
      if (left > 0) pending.set(id, left)
      else pending.delete(id)
    },
    inFlight: (id) => (pending.get(id) ?? 0) > 0
  }
}

/** Records just loaded, keeping the shown copy of those with edits still on their way. */
export function mergeLoaded<T extends { id: string }>(loaded: T[], shown: T[], edits: EditTracker): T[] {
  const byId = new Map(shown.map((r) => [r.id, r]))
  return loaded.map((r) => (edits.inFlight(r.id) ? (byId.get(r.id) ?? r) : r))
}

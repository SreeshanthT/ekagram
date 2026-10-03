import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import { openLocalDatabase, type LocalDatabase } from './db'
import { backupFile, readBackup, writeBackup } from './files'
import { createLocalStore } from './store'

// #140: a backup taken in this browser restores its notes (and everything else) as they were.

const opened: LocalDatabase[] = []
let n = 0
const open = () => {
  const db = openLocalDatabase(`backup-test-${++n}`)
  opened.push(db)
  return db
}

afterEach(async () => {
  for (const db of opened.splice(0)) {
    db.close()
    await db.delete()
  }
})

describe('backing up and restoring notes', () => {
  it('round-trips notes and sticky notes through a backup file, deletions included', async () => {
    const source = open()
    const store = createLocalStore(source)
    const task = await store.tasks.create({ title: 'Write report', dueDate: '2026-10-03' })
    const note = await store.notes.create({ kind: 'note', title: 'Plan', body: '# Plan\n- [ ] draft', taskId: task.id })
    const sticky = await store.notes.create({ kind: 'sticky', title: '', body: 'Call Sam', color: '#a8c8ff' })
    await store.notes.update(note.id, { pinned: true })
    const gone = await store.notes.create({ kind: 'note', title: 'Gone', body: '' })
    await store.notes.delete(gone.id)

    // As the file would be written, then read back.
    const text = JSON.stringify(await backupFile(source), null, 2)
    const file = readBackup(text)
    if (typeof file === 'string') throw new Error(file)

    const target = open()
    const other = createLocalStore(target)
    await other.notes.create({ kind: 'note', title: 'Replaced by the restore', body: '' })
    await writeBackup(target, file, true)

    const restored = await createLocalStore(target).notes.getAll()
    expect(restored).toEqual(await store.notes.getAll())
    expect(restored.map((x) => x.id).sort()).toEqual([note.id, sticky.id].sort())
    // The deletion is kept too, so restoring can't bring the note back.
    expect((await target.notes.get(gone.id))?.deletedAt).not.toBeNull()
  })
})

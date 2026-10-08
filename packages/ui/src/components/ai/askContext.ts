import type { Subtask } from '@ekagram/contract'

/** A task beyond its title, as "Ask doubts" (#150) sends it: its notes and subtasks. */
export function taskContext(notes: string, subtasks: Pick<Subtask, 'title' | 'completed'>[]): string {
  const list = subtasks.map((s) => `- [${s.completed ? 'x' : ' '}] ${s.title}`).join('\n')
  return [notes.trim(), list && `Subtasks:\n${list}`].filter(Boolean).join('\n\n')
}

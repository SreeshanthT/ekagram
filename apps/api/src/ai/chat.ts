import {
  AI_ASK_HISTORY_MAX_CHARS,
  AI_CHAT_MAX_MESSAGES,
  type AiChatMessage,
  type AiChatSubject
} from '@ekagram/contract'
import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { Db } from '../db/client'
import { aiChatMessages } from '../db/schema'
import type { AiMessage } from './provider'

// "Ask doubts" conversations (#150), one per task or note, kept on the server so they carry across
// devices; clearing one deletes it.

const ofSubject = (userId: string, subject: AiChatSubject) =>
  and(
    eq(aiChatMessages.userId, userId),
    eq(aiChatMessages.subjectKind, subject.kind),
    eq(aiChatMessages.subjectId, subject.id)
  )

/** The whole conversation, oldest first. */
export async function readChat(db: Db, userId: string, subject: AiChatSubject): Promise<AiChatMessage[]> {
  const rows = await db
    .select()
    .from(aiChatMessages)
    .where(ofSubject(userId, subject))
    .orderBy(asc(aiChatMessages.createdAt), asc(aiChatMessages.id))
  return rows.map((r) => ({ id: r.id, role: r.role, content: r.content, createdAt: r.createdAt.toISOString() }))
}

/** What goes back to the model with a new question: the most recent exchanges that fit the budget,
 *  whole (a question with its answer), oldest first. */
export function recentHistory(messages: Pick<AiChatMessage, 'role' | 'content'>[]): AiMessage[] {
  const kept: AiMessage[] = []
  let used = 0
  for (let i = messages.length - 1; i >= 1; i -= 2) {
    const [question, answer] = [messages[i - 1], messages[i]]
    if (question.role !== 'user' || answer.role !== 'assistant') continue
    used += question.content.length + answer.content.length
    if (used > AI_ASK_HISTORY_MAX_CHARS) break
    kept.unshift({ role: 'user', content: question.content }, { role: 'assistant', content: answer.content })
  }
  return kept
}

/** Records a question and its answer, then drops the oldest messages past the conversation's limit. */
export async function saveExchange(
  db: Db,
  userId: string,
  subject: AiChatSubject,
  question: string,
  answer: string,
  at: Date
): Promise<void> {
  const base = { userId, subjectKind: subject.kind, subjectId: subject.id }
  await db.transaction(async (tx) => {
    await tx.insert(aiChatMessages).values([
      { ...base, id: randomUUID(), role: 'user', content: question, createdAt: at },
      // A millisecond later, so the answer always sorts after its question.
      { ...base, id: randomUUID(), role: 'assistant', content: answer, createdAt: new Date(at.getTime() + 1) }
    ])
    const old = await tx
      .select({ id: aiChatMessages.id })
      .from(aiChatMessages)
      .where(ofSubject(userId, subject))
      .orderBy(desc(aiChatMessages.createdAt), desc(aiChatMessages.id))
      .offset(AI_CHAT_MAX_MESSAGES)
    if (old.length > 0)
      await tx.delete(aiChatMessages).where(
        inArray(
          aiChatMessages.id,
          old.map((r) => r.id)
        )
      )
  })
}

export async function clearChat(db: Db, userId: string, subject: AiChatSubject): Promise<void> {
  await db.delete(aiChatMessages).where(ofSubject(userId, subject))
}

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

/** A regenerate asked to replace an exchange that's no longer the conversation's last. */
export class AiChatChangedError extends Error {
  constructor() {
    super('The conversation changed on another device. Here it is as it is now.')
    this.name = 'AiChatChangedError'
  }
}

/** The latest part of a conversation, oldest first: enough for recentHistory, never all of it. */
export async function readRecentChat(db: Db, userId: string, subject: AiChatSubject): Promise<AiChatMessage[]> {
  const rows = await db
    .select()
    .from(aiChatMessages)
    .where(ofSubject(userId, subject))
    .orderBy(desc(aiChatMessages.createdAt), desc(aiChatMessages.id))
    .limit(RECENT_MESSAGES)
  return rows
    .reverse()
    .map((r) => ({ id: r.id, role: r.role, content: r.content, createdAt: r.createdAt.toISOString() }))
}

/** How many of the latest messages recentHistory looks through. */
const RECENT_MESSAGES = 40

/** What goes back to the model with a new question: the most recent exchanges that fit the budget,
 *  whole (a question directly followed by its answer), oldest first. Anything else (a question with no
 *  answer, two devices' questions interleaved) is skipped on its own, not with what's before it. */
export function recentHistory(messages: Pick<AiChatMessage, 'role' | 'content'>[]): AiMessage[] {
  const kept: AiMessage[] = []
  let used = 0
  let i = messages.length - 1
  while (i >= 1) {
    const [question, answer] = [messages[i - 1], messages[i]]
    if (question.role !== 'user' || answer.role !== 'assistant') {
      i -= 1
      continue
    }
    used += question.content.length + answer.content.length
    if (used > AI_ASK_HISTORY_MAX_CHARS) break
    kept.unshift({ role: 'user', content: question.content }, { role: 'assistant', content: answer.content })
    i -= 2
  }
  return kept
}

/** Records a question and its answer (in place of `replacing`), then drops the oldest messages past the conversation's limit. */
export async function saveExchange(
  db: Db,
  userId: string,
  subject: AiChatSubject,
  question: string,
  answer: string,
  at: Date,
  /** Messages this exchange replaces (an answer regenerated): deleted with it, or not at all. */
  replacing: string[] = []
): Promise<void> {
  const base = { userId, subjectKind: subject.kind, subjectId: subject.id }
  await db.transaction(async (tx) => {
    if (replacing.length > 0)
      await tx.delete(aiChatMessages).where(and(ofSubject(userId, subject), inArray(aiChatMessages.id, replacing)))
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

/** Every conversation the account has, including those about tasks and notes since deleted. */
export async function clearAllChats(db: Db, userId: string): Promise<void> {
  await db.delete(aiChatMessages).where(eq(aiChatMessages.userId, userId))
}

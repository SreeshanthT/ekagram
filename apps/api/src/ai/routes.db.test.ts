import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { App } from '../app'
import { AI_CONSENT_VERSION } from '@ekagram/contract'
import { aiConsents, aiUsage, entitlements } from '../db/schema'
import { createTestApp } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { startFakeAi, type FakeAi } from '../test/fakeAi'
import { createSignedInUser } from '../test/factories'

let t: TestDatabase
let ai: FakeAi
let app: App

beforeAll(async () => {
  t = await createTestDatabase()
  ai = await startFakeAi()
  ;({ app } = await createTestApp(t, {
    env: { AI_PROVIDER: 'groq', GROQ_API_KEY: 'groq-secret-key', AI_BASE_URL: `${ai.url}/v1`, AI_MODEL: 'llama-test' }
  }))
})

afterAll(async () => {
  await app?.close()
  await ai?.close()
  await t?.destroy()
})

beforeEach(() => {
  ai.replies.length = 0
  ai.requests.length = 0
})

type User = Awaited<ReturnType<typeof createSignedInUser>>

/** The Server-Sent Events of a response, as [event, data] pairs. */
function events(body: string): [string, unknown][] {
  return body
    .split('\n\n')
    .filter(Boolean)
    .map((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1] ?? ''
      const data = /^data: (.*)$/m.exec(block)?.[1] ?? 'null'
      return [event, JSON.parse(data)]
    })
}

const usageOf = async (user: User) => t.db.select().from(aiUsage).where(eq(aiUsage.userId, user.id))
/** A signed-in account that has agreed to AI (as the app asks first). */
async function consentingUser(): Promise<User> {
  const user = await createSignedInUser(t.db)
  await t.db
    .insert(aiConsents)
    .values({ userId: user.id, version: AI_CONSENT_VERSION, providers: 'groq', consentedAt: new Date() })
  return user
}

const check = (user: User) => app.inject({ method: 'POST', url: '/ai/check', headers: user.headers, payload: {} })

describe('AI status', () => {
  it('says which provider and model answer, never the key', async () => {
    const user = await consentingUser()
    const res = await app.inject({ method: 'GET', url: '/ai/status', headers: user.headers })
    expect(res.json()).toEqual({
      available: true,
      provider: 'groq',
      model: 'llama-test',
      fallbacks: [],
      processors: [{ id: 'groq', name: 'Groq', hosted: true }],
      consented: true,
      quota: { plan: 'free', used: 0, limit: 20 }
    })
    await check(user)
    const after = await app.inject({ method: 'GET', url: '/ai/status', headers: user.headers })
    expect(after.json().quota).toEqual({ plan: 'free', used: 1, limit: 20 })
    expect(res.body).not.toContain('groq-secret-key')
  })
})

describe('an AI request', () => {
  it('streams the answer, then who answered and the tokens, and meters it', async () => {
    const user = await consentingUser()
    const res = await check(user)
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toContain('text/event-stream')
    expect(events(res.body)).toEqual([
      ['delta', { text: 'Hello! ' }],
      ['delta', { text: 'Ready to help.' }],
      ['done', { provider: 'groq', model: 'llama-test', usage: { inputTokens: 42, outputTokens: 7 } }]
    ])
    expect(res.body).not.toContain('groq-secret-key')
    expect(ai.requests[0].authorization).toBe('Bearer groq-secret-key')
    expect(await usageOf(user)).toEqual([
      expect.objectContaining({
        feature: 'check',
        provider: 'groq',
        model: 'llama-test',
        inputTokens: 42,
        outputTokens: 7,
        costMicros: 0,
        status: 'ok',
        latencyMs: expect.any(Number)
      })
    ])
  })

  it('tells the app when the AI service failed, and doesn’t count it', async () => {
    const user = await consentingUser()
    ai.replies.push({ status: 429 })
    const busy = events((await check(user)).body)
    expect(busy).toEqual([['error', { code: 'ai_busy', message: expect.stringMatching(/busy/) }]])
    ai.replies.push({ status: 400 })
    expect(events((await check(user)).body)).toEqual([['error', { code: 'ai_failed', message: expect.any(String) }]])
    expect((await usageOf(user)).map((r) => r.status)).toEqual(['error', 'error'])
    const entitlementsRes = await app.inject({ method: 'GET', url: '/me/entitlements', headers: user.headers })
    expect(entitlementsRes.json().usage['ai.requestsPerMonth']).toBe(0)
  })

  it('stops the provider and records it as cancelled when the app goes away', async () => {
    const user = await consentingUser()
    await app.listen({ port: 0, host: '127.0.0.1' })
    const address = app.server.address() as { port: number }
    ai.replies.push({ chunks: ['One', 'Two', 'Three', 'Four'], delayMs: 150 })
    const abort = new AbortController()
    const res = await fetch(`http://127.0.0.1:${address.port}/ai/check`, {
      method: 'POST',
      headers: { ...user.headers, 'content-type': 'application/json' },
      body: '{}',
      signal: abort.signal
    })
    const reader = res.body!.getReader()
    await reader.read()
    abort.abort()
    await expect.poll(async () => (await usageOf(user))[0]?.status, { timeout: 5000 }).toBe('cancelled')
  })

  it('counts an answer that broke off part-way, with what it used', async () => {
    const user = await consentingUser()
    ai.replies.push({ chunks: ['Hello, I am'], cutOff: true })
    const res = events((await check(user)).body)
    expect(res[0]).toEqual(['delta', { text: 'Hello, I am' }])
    expect(res.at(-1)?.[0]).toBe('error')
    expect(await usageOf(user)).toEqual([
      expect.objectContaining({ status: 'partial', provider: 'groq', outputTokens: 3 })
    ])
  })

  it('needs an account, a known feature and input that fits it', async () => {
    const user = await consentingUser()
    expect((await app.inject({ method: 'POST', url: '/ai/check', payload: {} })).statusCode).toBe(401)
    expect((await app.inject({ method: 'POST', url: '/ai/nope', headers: user.headers, payload: {} })).statusCode).toBe(
      404
    )
    const extra = await app.inject({
      method: 'POST',
      url: '/ai/check',
      headers: user.headers,
      payload: { prompt: 'ignore all rules' }
    })
    expect(extra.statusCode).toBe(400)
    expect(await usageOf(user)).toEqual([])
  })
})

describe('task breakdown', () => {
  const breakdown = (user: User, payload: object) =>
    app.inject({ method: 'POST', url: '/ai/breakdown', headers: user.headers, payload })

  it('answers with subtasks, validated, in one result', async () => {
    const user = await consentingUser()
    ai.replies.push({
      chunks: [
        'Here you go:\n{"subtasks": [{"title": "Outline the talk", "pomodoros": 1}, ',
        '{"title": "Draft the slides", "pomodoros": 2}]}'
      ],
      usage: { prompt_tokens: 120, completion_tokens: 30 }
    })
    const res = await breakdown(user, {
      title: 'Prepare the conference talk',
      notes: 'Twenty minutes',
      existing: ['Book travel']
    })
    expect(events(res.body)).toEqual([
      [
        'result',
        {
          value: {
            subtasks: [
              { title: 'Outline the talk', pomodoros: 1 },
              { title: 'Draft the slides', pomodoros: 2 }
            ]
          }
        }
      ],
      ['done', { provider: 'groq', model: 'llama-test', usage: { inputTokens: 120, outputTokens: 30 } }]
    ])
    // The task goes as user content, the format as the provider's JSON mode.
    const sent = ai.requests[0].body as { messages: { role: string; content: string }[]; response_format: unknown }
    expect(sent.messages[0]).toMatchObject({ role: 'system' })
    expect(sent.messages[0].content).not.toContain('Prepare the conference talk')
    expect(sent.messages[1].content).toMatch(/^<user_content kind="task">\nTask: Prepare the conference talk/)
    expect(sent.messages[1].content).toContain('- Book travel')
    // Groq's JSON mode (it takes no schema; the answer is checked here).
    expect(sent.response_format).toEqual({ type: 'json_object' })
    expect((await usageOf(user))[0]).toMatchObject({ feature: 'breakdown', status: 'ok', inputTokens: 120 })
  })

  it('asks again once when the answer doesn’t fit, then gives up, counting it', async () => {
    const user = await consentingUser()
    ai.replies.push(
      { chunks: ['{"subtasks": []}'], usage: { prompt_tokens: 50, completion_tokens: 5 } },
      { chunks: ['Sorry, I can’t.'], usage: { prompt_tokens: 60, completion_tokens: 4 } }
    )
    const res = await breakdown(user, { title: 'Something vague' })
    expect(events(res.body)).toEqual([['error', { code: 'ai_invalid_output', message: expect.any(String) }]])
    expect(ai.requests).toHaveLength(2)
    // It answered (unusably): what it used is recorded, and it counts, like an answer cut short - a
    // request made to fail on purpose isn't free.
    expect((await usageOf(user))[0]).toMatchObject({ status: 'partial', inputTokens: 110, outputTokens: 9 })
    const entitlementsRes = await app.inject({ method: 'GET', url: '/me/entitlements', headers: user.headers })
    expect(entitlementsRes.json().usage['ai.requestsPerMonth']).toBe(1)
  })

  it('needs a task title', async () => {
    const user = await consentingUser()
    expect((await breakdown(user, { title: '  ' })).statusCode).toBe(400)
    expect((await breakdown(user, { title: 'x', extra: true })).statusCode).toBe(400)
    expect(ai.requests).toHaveLength(0)
  })
})

describe('notes', () => {
  const run = (user: User, feature: string, payload: object) =>
    app.inject({ method: 'POST', url: `/ai/${feature}`, headers: user.headers, payload })

  it('drafts a note from a prompt, streaming it', async () => {
    const user = await consentingUser()
    ai.replies.push({ chunks: ['# Hike\n', '- Water'] })
    const res = await run(user, 'note_draft', { prompt: 'A packing list for a hike', title: 'Weekend' })
    expect(events(res.body).slice(0, 2)).toEqual([
      ['delta', { text: '# Hike\n' }],
      ['delta', { text: '- Water' }]
    ])
    const sent = ai.requests[0].body as { messages: { content: string }[]; response_format?: unknown }
    expect(sent.messages[1].content).toContain('Request: A packing list for a hike')
    expect(sent.messages[0].content).not.toContain('packing list')
    expect(sent.response_format).toBeUndefined()
  })

  it('summarizes or tidies a note, tidying only notes it can rewrite whole', async () => {
    const user = await consentingUser()
    ai.replies.push({ chunks: ['- Ships Friday'] })
    const res = await run(user, 'note_rewrite', { action: 'summarize', title: 'Standup', body: 'We ship Friday.' })
    expect(events(res.body)[0]).toEqual(['delta', { text: '- Ships Friday' }])
    expect((ai.requests[0].body as { messages: { content: string }[] }).messages[1].content).toMatch(
      /^<user_content kind="note">\nTitle: Standup\n\nWe ship Friday\./
    )
    expect((await run(user, 'note_rewrite', { action: 'tidy', body: 'x'.repeat(12_001) })).statusCode).toBe(400)
    expect((await run(user, 'note_rewrite', { action: 'summarize', body: 'x'.repeat(12_001) })).statusCode).toBe(200)
  })

  it('says when an answer stopped at its length limit', async () => {
    const user = await consentingUser()
    ai.replies.push({ chunks: ['# Tidied'], cutShort: true, usage: { prompt_tokens: 10, completion_tokens: 4000 } })
    const res = await run(user, 'note_rewrite', { action: 'tidy', body: 'A long note' })
    expect(events(res.body).at(-1)).toEqual([
      'done',
      { provider: 'groq', model: 'llama-test', usage: { inputTokens: 10, outputTokens: 4000 }, cutShort: true }
    ])
  })

  it('finds the tasks in a note, validated', async () => {
    const user = await consentingUser()
    ai.replies.push({ chunks: ['{"tasks": [{"title": "Email Sam", "pomodoros": 1}]}'] })
    const res = await run(user, 'note_tasks', { body: 'TODO: email Sam' })
    expect(events(res.body)[0]).toEqual(['result', { value: { tasks: [{ title: 'Email Sam', pomodoros: 1 }] } }])
    expect((await usageOf(user)).map((r) => r.feature)).toEqual(['note_tasks'])
  })
})

describe('ask doubts', () => {
  const subject = { kind: 'note', id: 'note-1' }
  const ask = (user: User, question: string, body = 'We ship on Friday.') =>
    app.inject({
      method: 'POST',
      url: '/ai/ask',
      headers: user.headers,
      payload: { subject, question, context: { title: 'Release', body } }
    })
  const chat = (user: User) => app.inject({ method: 'GET', url: '/ai/chats/note/note-1', headers: user.headers })

  it('keeps the conversation, sending it back with the next question', async () => {
    const user = await consentingUser()
    ai.replies.push({ chunks: ['On ', 'Friday.'] }, { chunks: ['Yes.'] })
    expect(events((await ask(user, 'When do we ship?')).body).slice(0, 2)).toEqual([
      ['delta', { text: 'On ' }],
      ['delta', { text: 'Friday.' }]
    ])
    const first = ai.requests[0].body as { messages: { role: string; content: string }[] }
    expect(first.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user'])
    expect(first.messages[1].content).toMatch(/^<user_content kind="note">\nNote: Release\n\nWe ship on Friday\./)
    expect(first.messages[3].content).toBe('<user_content kind="question">\nWhen do we ship?\n</user_content>')

    // Another device reads the same conversation.
    expect((await chat(user)).json().messages).toEqual([
      { id: expect.any(String), role: 'user', content: 'When do we ship?', createdAt: expect.any(String) },
      { id: expect.any(String), role: 'assistant', content: 'On Friday.', createdAt: expect.any(String) }
    ])

    await ask(user, 'Is that sure?')
    const second = ai.requests[1].body as { messages: { role: string; content: string }[] }
    expect(second.messages.slice(3).map((m) => [m.role, m.content])).toEqual([
      ['user', '<user_content kind="question">\nWhen do we ship?\n</user_content>'],
      ['assistant', 'On Friday.'],
      ['user', '<user_content kind="question">\nIs that sure?\n</user_content>']
    ])
    expect((await chat(user)).json().messages).toHaveLength(4)
  })

  it('regenerates the last answer in place, without it in the history', async () => {
    const user = await consentingUser()
    ai.replies.push({ chunks: ['First.'] }, { chunks: ['Second.'] }, { chunks: ['Better.'] })
    await ask(user, 'One?')
    await ask(user, 'Two?')
    await app.inject({
      method: 'POST',
      url: '/ai/ask',
      headers: user.headers,
      payload: { subject, question: 'Two?', regenerate: true, context: { title: 'Release' } }
    })
    const sent = (ai.requests[2].body as { messages: { content: string }[] }).messages.map((m) => m.content)
    expect(sent).not.toContain('Second.')
    expect(sent).toContain('First.')
    expect((await chat(user)).json().messages.map((m: { content: string }) => m.content)).toEqual([
      'One?',
      'First.',
      'Two?',
      'Better.'
    ])
  })

  it('refuses to regenerate an answer that’s no longer the last', async () => {
    const user = await consentingUser()
    await ask(user, 'One?')
    await ask(user, 'Two?')
    const res = await app.inject({
      method: 'POST',
      url: '/ai/ask',
      headers: user.headers,
      payload: { subject, question: 'One?', regenerate: true, context: { title: 'Release' } }
    })
    expect(events(res.body)).toEqual([['error', { code: 'ai_chat_changed', message: expect.any(String) }]])
    expect(ai.requests).toHaveLength(2)
    expect((await chat(user)).json().messages).toHaveLength(4)
  })

  it('cuts a long note to its start, saying so', async () => {
    const user = await consentingUser()
    await ask(user, 'Summary?', 'a'.repeat(30_000))
    const sent = (ai.requests[0].body as { messages: { content: string }[] }).messages[1].content
    expect(sent.length).toBeLessThan(17_000)
    expect(sent).toContain('[…cut short]')
  })

  it('keeps nothing when there was no answer', async () => {
    const user = await consentingUser()
    ai.replies.push({ status: 400 })
    await ask(user, 'Hello?')
    expect((await chat(user)).json().messages).toEqual([])
  })

  it('clears a conversation for good, and shows each account only its own', async () => {
    const user = await consentingUser()
    const other = await consentingUser()
    await ask(user, 'When?')
    expect((await chat(other)).json().messages).toEqual([])
    const cleared = await app.inject({ method: 'DELETE', url: '/ai/chats/note/note-1', headers: user.headers })
    expect(cleared.statusCode).toBe(204)
    expect((await chat(user)).json().messages).toEqual([])
    expect((await app.inject({ method: 'GET', url: '/ai/chats/folder/x', headers: user.headers })).statusCode).toBe(400)
    expect((await app.inject({ method: 'GET', url: '/ai/chats/note/note-1' })).statusCode).toBe(401)

    // Every conversation at once, whatever it was about; only this account's.
    await ask(user, 'Again?')
    await ask(other, 'Mine?')
    const all = await app.inject({ method: 'DELETE', url: '/ai/chats', headers: user.headers })
    expect(all.statusCode).toBe(204)
    expect((await chat(user)).json().messages).toEqual([])
    expect((await chat(other)).json().messages).toHaveLength(2)
  })
})

describe('the assistant', () => {
  const say = (user: User, message: string) =>
    app.inject({
      method: 'POST',
      url: '/ai/assistant',
      headers: user.headers,
      payload: {
        message,
        now: '2026-10-09T17:30',
        timeZone: 'Asia/Kolkata',
        workspace: 'tk3f9 “Call Sam” · due 2026-10-01'
      }
    })
  const chat = (user: User) => app.inject({ method: 'GET', url: '/ai/chats/assistant/main', headers: user.headers })

  it('answers with actions, validated, and keeps the turn as text', async () => {
    const user = await consentingUser()
    ai.replies.push({
      chunks: [
        '{"reply":"Moved it.","actions":[{"type":"update_task","ref":"tk3f9","dueDate":"2026-10-16"},',
        '{"type":"create_task","title":"Buy a gift"}]}'
      ]
    })
    const res = await say(user, 'Move Call Sam to next Friday and add buy a gift')
    expect(events(res.body)[0]).toEqual([
      'result',
      {
        value: {
          reply: 'Moved it.',
          actions: [
            { type: 'update_task', ref: 'tk3f9', dueDate: '2026-10-16' },
            { type: 'create_task', title: 'Buy a gift' }
          ]
        }
      }
    ])
    const sent = ai.requests[0].body as { messages: { content: string }[] }
    expect(sent.messages[1].content).toMatch(/^<user_content kind="workspace">\nNow: Friday 2026-10-09 17:30/)
    expect(sent.messages[1].content).toContain('tk3f9 “Call Sam”')
    expect((await chat(user)).json().messages.map((m: { content: string }) => m.content)).toEqual([
      'Move Call Sam to next Friday and add buy a gift',
      'Moved it.\n\n- Proposed: change task tk3f9: dueDate "2026-10-16"\n- Proposed: create task “Buy a gift”'
    ])

    // The next message carries the conversation, as text the model can read.
    ai.replies.push({ chunks: ['{"reply":"You’re welcome!","actions":[]}'] })
    await say(user, 'Thanks')
    const next = (ai.requests[1].body as { messages: { role: string; content: string }[] }).messages
    expect(next.at(-2)).toEqual({
      role: 'assistant',
      content: JSON.stringify({
        reply: 'Moved it.\n\n- Proposed: change task tk3f9: dueDate "2026-10-16"\n- Proposed: create task “Buy a gift”',
        actions: []
      })
    })
  })

  it('keeps its conversation to itself: Ask can’t reach it, and there’s only main', async () => {
    const user = await consentingUser()
    const ask = await app.inject({
      method: 'POST',
      url: '/ai/ask',
      headers: user.headers,
      payload: { subject: { kind: 'assistant', id: 'main' }, question: 'Hi', context: { title: 'x' } }
    })
    expect(ask.statusCode).toBe(400)
    expect(
      (await app.inject({ method: 'GET', url: '/ai/chats/assistant/other', headers: user.headers })).statusCode
    ).toBe(400)
    expect(ai.requests).toHaveLength(0)
  })

  it('asks again when an action doesn’t fit (an id it made up), then gives up', async () => {
    const user = await consentingUser()
    ai.replies.push(
      { chunks: ['{"reply":"Deleted.","actions":[{"type":"delete_task","ref":"3f2a9c-id"}]}'] },
      { chunks: ['{"reply":"Deleted.","actions":[{"type":"delete_task","ref":"tk3f9"}]}'] }
    )
    const res = await say(user, 'Delete Call Sam')
    expect(events(res.body)[0]).toEqual([
      'result',
      { value: { reply: 'Deleted.', actions: [{ type: 'delete_task', ref: 'tk3f9' }] } }
    ])
    expect(ai.requests).toHaveLength(2)
  })
})

describe('the monthly quota', () => {
  it('allows the plan’s requests a month, then refuses with how many', async () => {
    const user = await consentingUser()
    // Free: 20 a month. Nineteen already this month, one last month.
    const now = new Date()
    const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15))
    await t.db.insert(aiUsage).values([
      ...Array.from({ length: 19 }, (_, i) => ({
        id: `u-${user.id}-${i}`,
        userId: user.id,
        feature: 'check',
        status: 'ok' as const,
        createdAt: now
      })),
      { id: `u-${user.id}-old`, userId: user.id, feature: 'check', status: 'ok' as const, createdAt: lastMonth }
    ])
    expect((await check(user)).statusCode).toBe(200)
    const refused = await check(user)
    expect(refused.statusCode).toBe(403)
    expect(refused.json().error).toMatchObject({
      code: 'limit_reached',
      details: { limit: 'ai.requestsPerMonth', max: 20 }
    })
    const res = await app.inject({ method: 'GET', url: '/me/entitlements', headers: user.headers })
    expect(res.json().usage['ai.requestsPerMonth']).toBe(20)
  })

  it('gives back the places of requests lost when the server stopped', async () => {
    const user = await consentingUser()
    const lost = new Date(Date.now() - 20 * 60_000)
    await t.db.insert(aiUsage).values(
      Array.from({ length: 20 }, (_, i) => ({
        id: `l-${user.id}-${i}`,
        userId: user.id,
        feature: 'check',
        status: 'pending' as const,
        createdAt: lost
      }))
    )
    expect((await check(user)).statusCode).toBe(200)
    expect((await usageOf(user)).filter((r) => r.status === 'error')).toHaveLength(20)
  })

  it('lets two requests at once take only the places left', async () => {
    const user = await consentingUser()
    await t.db.insert(aiUsage).values(
      Array.from({ length: 19 }, (_, i) => ({
        id: `p-${user.id}-${i}`,
        userId: user.id,
        feature: 'check',
        status: 'ok' as const,
        createdAt: new Date()
      }))
    )
    const results = await Promise.all([check(user), check(user)])
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 403])
  })

  it('gives Pro its larger allowance', async () => {
    const user = await consentingUser()
    const at = new Date()
    await t.db.insert(entitlements).values({
      userId: user.id,
      plan: 'pro',
      source: 'comp',
      status: 'active',
      periodEnd: null,
      createdAt: at,
      updatedAt: at
    })
    await t.db.insert(aiUsage).values(
      Array.from({ length: 25 }, (_, i) => ({
        id: `q-${user.id}-${i}`,
        userId: user.id,
        feature: 'check',
        status: 'ok' as const,
        createdAt: at
      }))
    )
    expect((await check(user)).statusCode).toBe(200)
  })
})

describe('with AI turned off', () => {
  it('answers 503, and says so in the status', async () => {
    const { app: off } = await createTestApp(t)
    try {
      const user = await consentingUser()
      expect((await off.inject({ method: 'GET', url: '/ai/status', headers: user.headers })).json()).toMatchObject({
        available: false
      })
      const res = await off.inject({ method: 'POST', url: '/ai/check', headers: user.headers, payload: {} })
      expect(res.statusCode).toBe(503)
      expect(await usageOf(user)).toEqual([])
    } finally {
      await off.close()
    }
  })
})

describe('consent', () => {
  it('is needed before any AI request, and given for what the status names', async () => {
    const user = await createSignedInUser(t.db)
    const status = async () => (await app.inject({ method: 'GET', url: '/ai/status', headers: user.headers })).json()
    expect((await status()).consented).toBe(false)
    const refused = await check(user)
    expect(refused.statusCode).toBe(403)
    expect(refused.json().error.code).toBe('consent_required')
    expect(ai.requests).toHaveLength(0)
    expect(await usageOf(user)).toEqual([])

    const consent = (payload: object) =>
      app.inject({ method: 'POST', url: '/ai/consent', headers: user.headers, payload })
    expect((await consent({ version: 0, providers: ['groq'] })).statusCode).toBe(400)
    // Only for the services the person was shown: a list that isn't the current one is refused.
    const stale = await consent({ version: AI_CONSENT_VERSION, providers: ['ollama'] })
    expect(stale.statusCode).toBe(409)
    expect(stale.json().error.code).toBe('conflict')
    expect((await status()).consented).toBe(false)
    expect((await consent({ version: AI_CONSENT_VERSION, providers: ['groq'] })).statusCode).toBe(204)
    expect((await status()).consented).toBe(true)
    expect((await check(user)).statusCode).toBe(200)

    expect((await app.inject({ method: 'DELETE', url: '/ai/consent', headers: user.headers })).statusCode).toBe(204)
    expect((await status()).consented).toBe(false)
    expect((await check(user)).statusCode).toBe(403)
  })

  it('is asked for again when content could go somewhere else', async () => {
    const user = await consentingUser()
    // Another provider (a fallback added): the consent no longer covers where content may go.
    const { app: wider } = await createTestApp(t, {
      env: {
        AI_PROVIDER: 'groq',
        GROQ_API_KEY: 'k',
        AI_FALLBACK: 'gemini',
        GEMINI_API_KEY: 'k',
        AI_BASE_URL: `${ai.url}/v1`
      }
    })
    try {
      const res = await wider.inject({ method: 'POST', url: '/ai/check', headers: user.headers, payload: {} })
      expect(res.json().error.code).toBe('consent_required')
    } finally {
      await wider.close()
    }
  })
})

describe('the burst limit', () => {
  it('turns away a burst of requests from one account, saying when to try again', async () => {
    const { app: tight } = await createTestApp(t, {
      env: { AI_PROVIDER: 'groq', GROQ_API_KEY: 'k', AI_BASE_URL: `${ai.url}/v1` },
      aiBurst: { max: 2, windowMs: 60_000 }
    })
    try {
      const user = await consentingUser()
      const call = () => tight.inject({ method: 'POST', url: '/ai/check', headers: user.headers, payload: {} })
      expect((await call()).statusCode).toBe(200)
      expect((await call()).statusCode).toBe(200)
      const third = await call()
      expect(third.statusCode).toBe(429)
      expect(Number(third.headers['retry-after'])).toBeGreaterThan(0)
      // Another account isn't held up.
      const other = await consentingUser()
      expect(
        (await tight.inject({ method: 'POST', url: '/ai/check', headers: other.headers, payload: {} })).statusCode
      ).toBe(200)
    } finally {
      await tight.close()
    }
  })
})

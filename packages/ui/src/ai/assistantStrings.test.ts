import { describe, expect, it } from 'vitest'
import { aiActionSchema } from '@ekagram/contract'
import en from '../i18n/en.json'
import { AI_ACTION_TYPES } from '@ekagram/contract/constants'
import { NOT_APPLICABLE, readAnswer } from './agentActions'

// The assistant (#231): every kind of action the API can send is one the app shows (with its words),
// every reason a card can't be applied is explained, and anything else in an answer is dropped.

const cards = en.ai.assistant.cards as Record<string, unknown>

describe('the assistant’s cards', () => {
  it('know every kind of action the API may send, each with its heading', () => {
    const fromContract = aiActionSchema.options.map((o) => o.shape.type.value)
    expect([...AI_ACTION_TYPES].sort()).toEqual([...fromContract].sort())
    for (const type of AI_ACTION_TYPES) expect(typeof cards[type], type).toBe('string')
  })

  it('explain every reason an action can’t be applied', () => {
    const why = cards.why as Record<string, string>
    for (const reason of NOT_APPLICABLE) expect(typeof why[reason], reason).toBe('string')
  })

  it('read an answer defensively', () => {
    expect(readAnswer(null)).toBeNull()
    expect(readAnswer({ reply: 3 })).toBeNull()
    expect(
      readAnswer({
        reply: 'Hi',
        actions: [{ type: 'create_task', title: 'x' }, { type: 'launch_rocket' }, null, 'nope']
      })
    ).toEqual({ reply: 'Hi', actions: [{ type: 'create_task', title: 'x' }] })
  })
})

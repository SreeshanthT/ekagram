import { AI_ASK_HISTORY_MAX_CHARS } from '@ekagram/contract'
import { describe, expect, it } from 'vitest'
import { recentHistory } from './chat'

const exchange = (q: string, a: string) => [
  { role: 'user' as const, content: q },
  { role: 'assistant' as const, content: a }
]

describe('the conversation sent with a question', () => {
  it('is the most recent whole exchanges that fit, oldest first', () => {
    const half = 'x'.repeat(AI_ASK_HISTORY_MAX_CHARS / 4)
    const messages = [...exchange('first', half + half), ...exchange('second', half), ...exchange('third', half)]
    expect(recentHistory(messages).map((m) => m.content)).toEqual(['second', half, 'third', half])
  })

  it('skips anything that isn’t a question with its answer', () => {
    expect(recentHistory([{ role: 'assistant', content: 'stray' }, ...exchange('q', 'a')])).toEqual(exchange('q', 'a'))
    expect(recentHistory([...exchange('q', 'a'), { role: 'user', content: 'unanswered' }])).toEqual(exchange('q', 'a'))
    // Two devices' questions interleaved: only the pair that reads as one is kept, and earlier ones still are.
    expect(
      recentHistory([
        ...exchange('first', 'one'),
        { role: 'user', content: 'q1' },
        { role: 'user', content: 'q2' },
        { role: 'assistant', content: 'a1' },
        { role: 'assistant', content: 'a2' }
      ]).map((m) => m.content)
    ).toEqual(['first', 'one', 'q2', 'a1'])
  })
})

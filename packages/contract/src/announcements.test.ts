import { describe, expect, it } from 'vitest'
import { announcementInputSchema } from './announcements'
import { readAnnouncements } from './constants'

const input = {
  title: 'Maintenance',
  body: 'Tonight',
  kind: 'banner',
  platforms: ['web'],
  plans: [],
  startsAt: '2026-10-01T10:00:00.000Z',
  endsAt: null,
  published: true
}

describe('announcements (#160)', () => {
  it('reads only well-formed announcements from an answer', () => {
    const ok = { id: 'a', version: 'v1', title: 'T', body: 'B', kind: 'modal' }
    expect(readAnnouncements({ announcements: [ok, { ...ok, kind: 'toast' }, null, { id: 1 }] })).toEqual([ok])
    expect(readAnnouncements({})).toBeNull()
    expect(readAnnouncements('nope')).toBeNull()
  })

  it('needs an end after the start', () => {
    expect(announcementInputSchema.safeParse(input).success).toBe(true)
    expect(announcementInputSchema.safeParse({ ...input, endsAt: '2026-10-01T10:00:00.000Z' }).success).toBe(false)
    expect(announcementInputSchema.safeParse({ ...input, endsAt: '2026-10-02T10:00:00.000Z' }).success).toBe(true)
    expect(announcementInputSchema.safeParse({ ...input, platforms: ['tv'] }).success).toBe(false)
    expect(announcementInputSchema.safeParse({ ...input, title: '   ' }).success).toBe(false)
  })
})

import { describe, expect, it } from 'vitest'
import { unsubscribedEvent } from '../src/server/notify.js'

describe('unsubscribed event', () => {
  it('is null when the unsubscribe marked no row', () => {
    expect(unsubscribedEvent([])).toBeNull()
  })

  it('carries the email, every source it marked and the time', () => {
    const at = new Date('2026-12-28T10:00:00Z')
    const event = unsubscribedEvent([
      { email: 'jane@example.com', source: 'waitlist', unsubscribed_at: at },
      { email: 'jane@example.com', source: 'calculator', unsubscribed_at: at },
    ])

    expect(event).toEqual({
      email: 'jane@example.com',
      sources: ['calculator', 'waitlist'],
      unsubscribedAt: '2026-12-28T10:00:00.000Z',
    })
  })
})

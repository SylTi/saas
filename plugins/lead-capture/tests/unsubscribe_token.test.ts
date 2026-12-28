import { describe, expect, it } from 'vitest'
import {
  createUnsubscribeToken,
  unsubscribeUrl,
  verifyUnsubscribeToken,
} from '../src/server/unsubscribe_token.js'

const SECRET = 'test-app-key'
const LEAD = '2f1c6a52-6f0e-4b7a-9d55-0c5a8f1e2b3c'

describe('unsubscribe token', () => {
  it('carries the lead id', () => {
    const token = createUnsubscribeToken(LEAD, SECRET)

    expect(token.startsWith(`${LEAD}.`)).toBe(true)
    expect(verifyUnsubscribeToken(token, SECRET)).toBe(LEAD)
  })

  it('refuses a tampered token', () => {
    const token = createUnsubscribeToken(LEAD, SECRET)
    const other = '00000000-0000-4000-8000-000000000000'
    const signature = token.split('.')[1]
    const flipped = signature.slice(0, -1) + (signature.endsWith('A') ? 'B' : 'A')

    expect(verifyUnsubscribeToken(`${other}.${signature}`, SECRET)).toBeNull()
    expect(verifyUnsubscribeToken(`${LEAD}.${flipped}`, SECRET)).toBeNull()
    expect(verifyUnsubscribeToken(createUnsubscribeToken(LEAD, 'other-key'), SECRET)).toBeNull()
    expect(verifyUnsubscribeToken(`${token}.extra`, SECRET)).toBeNull()
    expect(verifyUnsubscribeToken(LEAD, SECRET)).toBeNull()
    expect(verifyUnsubscribeToken(undefined, SECRET)).toBeNull()
  })

  it('needs APP_KEY', () => {
    expect(() => createUnsubscribeToken(LEAD, '')).toThrow(/APP_KEY/)
  })

  it('builds the link on the API origin', () => {
    process.env.APP_KEY = SECRET
    const url = new URL(unsubscribeUrl('https://api.example.com', LEAD))

    expect(url.origin + url.pathname).toBe(
      'https://api.example.com/api/v1/apps/lead-capture/public/unsubscribe'
    )
    expect(verifyUnsubscribeToken(url.searchParams.get('token'), SECRET)).toBe(LEAD)
  })
})

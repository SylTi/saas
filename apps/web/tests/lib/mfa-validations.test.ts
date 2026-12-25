import { describe, expect, it } from 'vitest'
import { disableMfaSchema, loginSchema, mfaCodeSchema } from '@/lib/validations'

const credentials = { email: 'user@example.com', password: 'password123' }

describe('MFA code formats', () => {
  it.each(['123456', 'ACDEF-GHJKM', 'ACDEFGHJKM', 'acdef-ghjkm'])(
    'login and disable accept %s',
    (code) => {
      expect(loginSchema.safeParse({ ...credentials, mfaCode: code }).success).toBe(true)
      expect(disableMfaSchema.safeParse({ code }).success).toBe(true)
    }
  )

  it.each(['12345', '1234567', '12a456', 'ACDEF', 'ACDEF-GHJK', 'ACDE-FGHJKM', 'ACDEF_GHJKM'])(
    'login and disable reject %s',
    (code) => {
      expect(loginSchema.safeParse({ ...credentials, mfaCode: code }).success).toBe(false)
      expect(disableMfaSchema.safeParse({ code }).success).toBe(false)
    }
  )

  it('trims surrounding whitespace', () => {
    expect(disableMfaSchema.parse({ code: ' ACDEF-GHJKM ' }).code).toBe('ACDEF-GHJKM')
  })

  it('login still accepts a missing or empty code', () => {
    expect(loginSchema.safeParse(credentials).success).toBe(true)
    expect(loginSchema.safeParse({ ...credentials, mfaCode: '' }).success).toBe(true)
  })

  it('enabling MFA rejects a backup code', () => {
    expect(mfaCodeSchema.safeParse({ code: 'ACDEF-GHJKM' }).success).toBe(false)
  })
})

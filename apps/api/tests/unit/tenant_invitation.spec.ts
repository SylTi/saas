import { test } from '@japa/runner'
import TenantInvitation from '#models/tenant_invitation'

test.group('TenantInvitation tokens', () => {
  test('hashes a token to the digest the migration computes in SQL', ({ assert }) => {
    // SELECT encode(sha256(convert_to('0123456789abcdef...', 'UTF8')), 'hex')
    assert.equal(
      TenantInvitation.hashToken('0123456789abcdef'.repeat(4)),
      'a8ae6e6ee929abea3afcfc5258c8ccd6f85273e0d4626d26c7279f3250f77c8e'
    )
  })

  test('never serializes the stored hash', ({ assert }) => {
    const invitation = new TenantInvitation().fill({ email: 'invitee@example.com', token: 'hash' })

    assert.deepEqual(invitation.serialize(), { email: 'invitee@example.com' })
  })
})

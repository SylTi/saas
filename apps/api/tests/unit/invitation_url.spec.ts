import { test } from '@japa/runner'
import { buildInvitationUrl } from '#utils/invitation_url'

test.group('buildInvitationUrl', () => {
  test('points to the invitation page and encodes the token', ({ assert }) => {
    assert.equal(
      buildInvitationUrl('https://app.example.com', 'a+b&c'),
      'https://app.example.com/tenant/invite?token=a%2Bb%26c'
    )
  })
})

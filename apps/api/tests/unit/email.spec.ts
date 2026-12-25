import { test } from '@japa/runner'
import {
  canonicalizeEmail,
  getEmailLookupCandidates,
  isPlaceholderEmail,
  isSameEmail,
  placeholderEmail,
} from '#utils/email'

test.group('Email canonicalization', () => {
  test('maps the spellings of one mailbox to one address', async ({ assert }) => {
    assert.equal(await canonicalizeEmail('John.Doe+news@Gmail.com'), 'johndoe@gmail.com')
    assert.equal(await canonicalizeEmail(' User@Example.com '), 'user@example.com')
  })

  test('keeps Yahoo addresses that may belong to different people apart', async ({ assert }) => {
    assert.equal(await canonicalizeEmail('a-b@yahoo.com'), 'a-b@yahoo.com')
  })

  test('keeps an address that consists of a tag only', async ({ assert }) => {
    assert.equal(await canonicalizeEmail('+Tag@gmail.com'), '+tag@gmail.com')
  })

  test('tells whether two addresses reach the same mailbox', async ({ assert }) => {
    assert.isTrue(await isSameEmail('John.Doe@Gmail.com', 'johndoe+news@gmail.com'))
    assert.isFalse(await isSameEmail('a@yahoo.com', 'a-b@yahoo.com'))
    assert.isFalse(await isSameEmail('+one@gmail.com', '+two@gmail.com'))
  })

  test('recognizes the address of an account without an email', ({ assert }) => {
    assert.equal(placeholderEmail('github', '42'), 'github_42@oauth.local')
    assert.isTrue(isPlaceholderEmail(placeholderEmail('github', '42')))
    assert.isTrue(isPlaceholderEmail('GitHub_42@OAuth.local'))
    assert.isFalse(isPlaceholderEmail('user@example.com'))
    assert.isFalse(isPlaceholderEmail('oauth.local@example.com'))
  })

  test('also looks up the address as a provider returned it', async ({ assert }) => {
    assert.deepEqual(await getEmailLookupCandidates('John.Doe@Gmail.com'), [
      'johndoe@gmail.com',
      'john.doe@gmail.com',
      'John.Doe@Gmail.com',
    ])
  })
})

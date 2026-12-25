import { test } from '@japa/runner'
import sinon from 'sinon'
import { GithubDriver } from '@adonisjs/ally/drivers/github'
import { VerifiedEmailGithubDriver } from '#services/verified_email_github_driver'

interface DriverInternals {
  getUserInfo(token: string): Promise<Record<string, unknown>>
  getUserEmail(token: string): Promise<{ email: string; verified: boolean } | undefined>
}

test.group('VerifiedEmailGithubDriver', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  for (const verified of [true, false]) {
    test(`reports an email whose verified flag is ${verified}`, async ({ assert }) => {
      const prototype = GithubDriver.prototype as unknown as DriverInternals
      sandbox.stub(prototype, 'getUserInfo').resolves({
        id: 1,
        email: 'public-profile@example.com',
        emailVerificationState: 'verified',
      })
      sandbox.stub(prototype, 'getUserEmail').resolves({ email: 'user@example.com', verified })
      const ctx = {
        request: { encryptedCookie: () => undefined },
        response: { clearCookie: () => {} },
        logger: { trace: () => {} },
      }
      const driver = new VerifiedEmailGithubDriver(ctx as never, {
        clientId: 'id',
        clientSecret: 'secret',
        callbackUrl: 'http://localhost/callback',
      })

      const user = await driver.userFromToken('token')

      assert.equal(user.email, 'user@example.com')
      assert.equal(user.emailVerificationState, verified ? 'verified' : 'unverified')
    })
  }
})

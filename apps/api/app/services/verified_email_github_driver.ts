import { GithubDriver } from '@adonisjs/ally/drivers/github'

/**
 * GitHub driver that only trusts the verification status GitHub reports.
 *
 * The stock driver marks the public profile email as verified because it is
 * present; the profile endpoint says nothing about verification. Dropping that
 * email makes the driver read the emails endpoint, which has a `verified` flag.
 */
export class VerifiedEmailGithubDriver extends GithubDriver {
  protected async getUserInfo(
    ...args: Parameters<GithubDriver['getUserInfo']>
  ): ReturnType<GithubDriver['getUserInfo']> {
    const user = await super.getUserInfo(...args)
    return { ...user, email: null, emailVerificationState: 'unsupported' }
  }
}

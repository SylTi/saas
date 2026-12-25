import { Exception } from '@adonisjs/core/exceptions'
import type User from '#models/user'
import type { LoginMethod } from '#models/login_history'
import { importOptional } from '#utils/optional_import'

export interface SignInAttempt {
  user: User
  /** First factor used, e.g. 'password' or 'google' */
  method: LoginMethod
}

export interface SignInDenial {
  error: string
  message: string
  /** Extra fields merged into the JSON error response */
  details?: Record<string, unknown>
}

/**
 * Contract of the optional `#services/sign_in_policy_extension` module, which
 * must export an object of this type named `signInPolicyExtension`.
 *
 * The user may have been created or linked in the transaction that is still open, which is
 * rolled back when the sign-in is denied. Query through the models or `systemOps`, which
 * join that transaction: another connection does not see the user yet.
 */
export interface SignInPolicyExtension {
  checkSignIn(attempt: SignInAttempt): Promise<SignInDenial | null>
}

/**
 * Raised when an installed policy cannot give an answer. The sign-in is refused.
 */
export class SignInPolicyUnavailableError extends Exception {
  static status = 503
  static code = 'E_SIGN_IN_POLICY_UNAVAILABLE'
  static message = 'Sign-in is temporarily unavailable. Please try again later.'
}

/**
 * Asks an optional installed module whether a user may sign in with a method.
 *
 * Every sign-in path must call `check` after the first factor and before a
 * session is created.
 */
export class SignInPolicy {
  constructor(private loadExtension: () => Promise<SignInPolicyExtension | null>) {}

  /**
   * @returns null when the sign-in is allowed, the reason otherwise
   */
  async check(attempt: SignInAttempt): Promise<SignInDenial | null> {
    try {
      const extension = await this.loadExtension()
      return extension ? await extension.checkSignIn(attempt) : null
    } catch (error) {
      throw new SignInPolicyUnavailableError(undefined, { cause: error })
    }
  }
}

export const signInPolicy = new SignInPolicy(async () => {
  const module = await importOptional(
    // @ts-ignore - Optional module: not installed by default
    () => import('#services/sign_in_policy_extension'),
    'services/sign_in_policy_extension'
  )
  return module ? module.signInPolicyExtension : null
})

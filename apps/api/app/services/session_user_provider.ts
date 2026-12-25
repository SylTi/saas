import { SessionLucidUserProvider } from '@adonisjs/auth/session'
import type { SessionGuardUser } from '@adonisjs/auth/types/session'
import type { HttpContext } from '@adonisjs/core/http'
import type User from '#models/user'

/**
 * Absolute session lifetime. The cookie `age` only bounds inactivity and is
 * enforced by the browser, not by the server.
 */
export const MAX_SESSION_LIFETIME_SECONDS = 24 * 60 * 60

/** How long a sign-in proves that the owner of the account is present */
export const RECENT_SIGN_IN_SECONDS = 10 * 60

/** How long the user has to finish a change that hasRecentSignIn() or a credential allowed */
export const PENDING_CHANGE_LIFETIME_MS = 10 * 60 * 1000

const SESSION_USER_ID = /^(\d+)\.(\d+)\.(\d+)$/

function nowInSeconds(): number {
  return Math.floor(Date.now() / 1000)
}

/**
 * Tell whether the current session was opened a few minutes ago.
 *
 * A session alone must not change how the account is signed in to, for example with a second
 * factor or a linked provider: it may be stolen. Such an action needs a credential of the
 * account or a recent sign-in. Every session is opened by a sign-in, or by a request that
 * checked a credential. Auth tokens are not covered: a session is enough to create one.
 */
export function hasRecentSignIn({ auth, session }: HttpContext): boolean {
  const match = SESSION_USER_ID.exec(String(session.get(auth.use('web').sessionKeyName)))
  return match !== null && nowInSeconds() - Number(match[3]) < RECENT_SIGN_IN_SECONDS
}

/**
 * Session user provider with revocable sessions.
 *
 * Sessions live in an encrypted cookie, so the server cannot delete them. The
 * identifier kept in the session is therefore "<user id>.<session version>.<issued at>",
 * and it is refused when the version differs from `users.session_version` or when
 * the session is too old. The user row is loaded on every authenticated request
 * anyway, so the check costs no extra query.
 */
export class RevocableSessionUserProvider extends SessionLucidUserProvider<typeof User> {
  async createUserForGuard(user: User): Promise<SessionGuardUser<User>> {
    const guardUser = await super.createUserForGuard(user)

    return {
      // A freshly inserted model does not carry the column default
      getId: () => `${guardUser.getId()}.${user.sessionVersion ?? 0}.${nowInSeconds()}`,
      getOriginal: () => user,
    }
  }

  async findById(identifier: string | number | BigInt): Promise<SessionGuardUser<User> | null> {
    const match = SESSION_USER_ID.exec(String(identifier))
    if (!match) {
      return null
    }

    const [userId, version, issuedAt] = match.slice(1).map(Number)
    if (nowInSeconds() - issuedAt >= MAX_SESSION_LIFETIME_SECONDS) {
      return null
    }

    const guardUser = await super.findById(userId)
    return guardUser?.getOriginal().sessionVersion === version ? guardUser : null
  }
}

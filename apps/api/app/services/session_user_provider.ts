import { SessionLucidUserProvider } from '@adonisjs/auth/session'
import type { SessionGuardUser } from '@adonisjs/auth/types/session'
import type User from '#models/user'

/**
 * Absolute session lifetime. The cookie `age` only bounds inactivity and is
 * enforced by the browser, not by the server.
 */
export const MAX_SESSION_LIFETIME_SECONDS = 24 * 60 * 60

const SESSION_USER_ID = /^(\d+)\.(\d+)\.(\d+)$/

function nowInSeconds(): number {
  return Math.floor(Date.now() / 1000)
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

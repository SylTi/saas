import type { HttpContext } from '@adonisjs/core/http'
import type { LoginMethod } from '#models/login_history'

export const PENDING_MFA_KEY = 'pending_mfa'

/** Sign-in whose first factor passed, kept in the session until the second one does */
export interface PendingMfa {
  userId: number
  sessionVersion: number
  method: LoginMethod
  expiresAt: number
}

export function getPendingMfa(ctx: HttpContext): PendingMfa | undefined {
  return ctx.session.get(PENDING_MFA_KEY) as PendingMfa | undefined
}

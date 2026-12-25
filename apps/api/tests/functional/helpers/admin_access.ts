import type request from 'supertest'
import type User from '#models/user'
import { createUser, loginAndGetCookie } from './plugin_purchase_fixtures.js'

/**
 * Session cookies of a new admin.
 */
export async function adminCookies(): Promise<string[]> {
  const admin = await createUser('admin')
  return loginAndGetCookie(admin.email)
}

/**
 * Send an admin request without a session, then as each of these users, who are not admins.
 * Throws unless all of them are refused.
 */
export async function expectAdminOnly(send: () => request.Test, users: User[]): Promise<void> {
  await send().set('Accept', 'application/json').expect(401)
  for (const user of users) {
    await send()
      .set('Accept', 'application/json')
      .set('Cookie', await loginAndGetCookie(user.email))
      .expect(403, { error: 'Forbidden', message: 'Admin access required' })
  }
}

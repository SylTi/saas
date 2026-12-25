import { redirect } from 'next/navigation'
import { verifySession, type ServerUser } from '@/lib/server/auth'

/**
 * Get the signed-in user of a page, or leave the page.
 *
 * A signed-out visitor is sent to login and comes back to `callbackUrl`. When the
 * API cannot answer, the error page is shown instead: the session may still be valid.
 */
export async function requireSessionUser(callbackUrl: string): Promise<ServerUser> {
  const session = await verifySession()

  if (session.status === 'unauthenticated') {
    redirect(`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`)
  }
  if (session.status === 'unavailable') {
    throw new Error('Session verification is unavailable')
  }
  return session.user
}

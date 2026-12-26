/**
 * OAuth providers that the login, register and settings pages offer (Server Components only).
 *
 * The API decides which providers are enabled (both credentials set). The main-app
 * design may narrow that list with `oauthProviders`.
 */

import { connection } from 'next/server'
import { loadMainAppDesign } from '@saas/config/main-app'
import type { OAuthProvider } from '@/lib/auth'
import { getApiBaseUrl } from './api-base-url'
import { isSafeMode } from './safe-mode'

const KNOWN_PROVIDERS: readonly OAuthProvider[] = ['google', 'github']

const FETCH_TIMEOUT_MS = 5000

/** The enabled providers that the design allows. Unset allows them all. */
export function narrowOAuthProviders(
  enabled: readonly OAuthProvider[],
  allowed: readonly string[] | undefined
): OAuthProvider[] {
  return allowed ? enabled.filter((provider) => allowed.includes(provider)) : [...enabled]
}

/** Without an answer from the API no provider is offered: its buttons could only fail. */
async function fetchEnabledProviders(): Promise<OAuthProvider[]> {
  try {
    const response = await fetch(`${getApiBaseUrl()}/api/v1/auth/oauth/providers`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    if (!response.ok) {
      console.error('[getOAuthProviders] API returned', response.status)
      return []
    }
    const body = (await response.json()) as { data?: unknown }
    const names: unknown[] = Array.isArray(body.data) ? body.data : []
    return KNOWN_PROVIDERS.filter((provider) => names.includes(provider))
  } catch (error) {
    console.error('[getOAuthProviders] Failed to load the OAuth providers:', error)
    return []
  }
}

async function loadDesignProviders(): Promise<readonly string[] | undefined> {
  if (isSafeMode()) {
    return undefined
  }
  try {
    return (await loadMainAppDesign()).oauthProviders
  } catch {
    return undefined
  }
}

export async function getOAuthProviders(): Promise<OAuthProvider[]> {
  // Read at each request: a page prerendered at build time would keep the list of that moment.
  // Declared before the fetch, whose errors are caught, so Next never swallows it.
  await connection()
  const [enabled, allowed] = await Promise.all([fetchEnabledProviders(), loadDesignProviders()])
  return narrowOAuthProviders(enabled, allowed)
}

'use client'

import { createContext, useContext, type ReactNode } from 'react'
import type { OAuthProvider } from '@/lib/auth'

/** Rendered by the server (see lib/server/oauth-providers.ts), so no button appears late */
const OAuthProvidersContext = createContext<readonly OAuthProvider[]>([])

export function OAuthProvidersProvider({
  providers,
  children,
}: {
  providers: readonly OAuthProvider[]
  children: ReactNode
}): React.ReactElement {
  return (
    <OAuthProvidersContext.Provider value={providers}>{children}</OAuthProvidersContext.Provider>
  )
}

/** The OAuth providers to offer: none outside an OAuthProvidersProvider */
export function useOAuthProviders(): readonly OAuthProvider[] {
  return useContext(OAuthProvidersContext)
}

import type { ReactNode } from 'react'
import { OAuthProvidersProvider } from '@/contexts/oauth-providers-context'
import { getOAuthProviders } from '@/lib/server/oauth-providers'

/** Loads the OAuth providers that the settings page offers to link */
export default async function SettingsLayout({
  children,
}: {
  children: ReactNode
}): Promise<React.ReactElement> {
  const providers = await getOAuthProviders()
  return <OAuthProvidersProvider providers={providers}>{children}</OAuthProvidersProvider>
}

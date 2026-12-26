import type { ReactNode } from 'react'
import { OAuthProvidersProvider } from '@/contexts/oauth-providers-context'
import { getOAuthProviders } from '@/lib/server/oauth-providers'

/**
 * Auth layout component.
 *
 * NOTE: Shell rendering is handled by ShellWrapper in the root providers.
 * This layout passes children through - the actual auth shell structure
 * comes from the design system (DefaultAuthShell or design.authOverride.shell).
 *
 * It loads the OAuth providers on the server, so their buttons are in the first render.
 */
export default async function AuthLayout({
  children,
}: {
  children: ReactNode
}): Promise<React.ReactElement> {
  const providers = await getOAuthProviders()
  // Shell structure is provided by ShellWrapper via the design system
  return <OAuthProvidersProvider providers={providers}>{children}</OAuthProvidersProvider>
}

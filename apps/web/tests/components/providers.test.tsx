import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { usePluginAuth } from '@saas/plugins-core/framework'
import { Providers } from '@/components/providers'

const { me } = vi.hoisted(() => ({ me: vi.fn() }))

function Passthrough({ children }: { children?: ReactNode }): React.ReactElement {
  return <>{children}</>
}

function PluginAppProviders({ children }: { children: ReactNode }): React.ReactElement {
  const { user } = usePluginAuth()
  return (
    <>
      <p>plugin sees {user?.email ?? 'nobody'}</p>
      {children}
    </>
  )
}

vi.mock('@/lib/auth', () => ({ authApi: { me, login: vi.fn(), logout: vi.fn() } }))
vi.mock('@saas/config/plugins/client', () => ({ clientPluginLoaders: {} }))
vi.mock('@saas/config/main-app/client', () => ({
  loadMainAppClientDesign: async () => ({ AppProviders: PluginAppProviders }),
}))
vi.mock('@/contexts/design-context', () => ({ DesignProvider: Passthrough }))
vi.mock('@/contexts/navigation-context', () => ({ NavigationProvider: Passthrough }))
vi.mock('@/components/shells/shell-wrapper', () => ({ ShellWrapper: Passthrough }))
vi.mock('@/components/header', () => ({ Header: () => null }))
vi.mock('@/components/document-title', () => ({ DocumentTitle: () => null }))

describe('Providers', () => {
  it('renders the plugin AppProviders where usePluginAuth sees the signed-in user', async () => {
    me.mockResolvedValue({
      id: 1,
      email: 'user@example.test',
      fullName: null,
      role: 'user',
      currentTenantId: null,
      currentTenant: null,
      effectiveSubscriptionTier: { id: 1, slug: 'free', name: 'Free', level: 0 },
    })

    render(
      <Providers siteTitle="Example" homePath="/dashboard" initialHasUserInfoCookie initialUserRole="user">
        <p>page</p>
      </Providers>
    )

    expect(await screen.findByText('plugin sees user@example.test')).toBeInTheDocument()
    expect(screen.getByText('page')).toBeInTheDocument()
  })
})

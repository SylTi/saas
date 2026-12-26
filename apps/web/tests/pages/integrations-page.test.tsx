import type { ReactElement } from 'react'
import type { PluginAuthTokenKind } from '@saas/plugins-core'
import { describe, expect, it, vi } from 'vitest'
import IntegrationsSettingsPage from '@/app/profile/settings/integrations/page'

const { manifest } = vi.hoisted(() => ({
  manifest: { displayName: 'App', authTokens: { kinds: [] as PluginAuthTokenKind[] } },
}))

vi.mock('@saas/config/plugins/client', () => ({
  getMainAppPluginId: () => 'main-app',
  loadClientPluginManifest: async () => manifest,
}))
vi.mock('@/lib/i18n/server', () => ({
  getServerI18n: async () => ({ t: (key: string): string => key }),
}))

const scopes = [{ id: 'read', label: 'Read' }]

describe('integrations settings page', () => {
  it('offers no token creation for an OAuth kind, and links to its page', async () => {
    manifest.authTokens.kinds = [
      { id: 'api', title: 'API', scopes },
      { id: 'assistant', title: 'Assistants', issuer: 'oauth', scopes, routes: [] },
      { id: 'linked', title: 'Linked', issuer: 'oauth', page: '/apps/mcp', scopes, routes: [] },
    ]

    const page = (await IntegrationsSettingsPage()) as ReactElement<{
      tokenKinds: PluginAuthTokenKind[]
      linkedKinds: PluginAuthTokenKind[]
    }>

    expect(page.props.tokenKinds.map(({ id }) => id)).toEqual(['api'])
    expect(page.props.linkedKinds.map(({ id }) => id)).toEqual(['linked'])
  })
})

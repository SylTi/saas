import type { ReactElement } from 'react'
import type { PluginAuthTokenKind } from '@saas/plugins-core'
import { getMainAppPluginId, loadClientPluginManifest } from '@saas/config/plugins/client'
import { getServerI18n } from '@/lib/i18n/server'
import IntegrationsClient from './integrations-client'

export default async function IntegrationsSettingsPage(): Promise<ReactElement> {
  const { t } = await getServerI18n('skeleton')
  const pluginId = getMainAppPluginId()
  const manifest = await loadClientPluginManifest(pluginId)
  const kinds = (manifest?.authTokens?.kinds ?? []) as PluginAuthTokenKind[]
  // OAuth kinds are issued by sign-in only: they show up as a link to their page, if any
  const tokenKinds = kinds.filter((kind) => !kind.page && kind.issuer !== 'oauth')
  const linkedKinds = kinds.filter(
    (kind): kind is PluginAuthTokenKind & { page: string } => !!kind.page,
  )
  const appName = manifest?.displayName ?? t('integrations.thisApp')

  return (
    <IntegrationsClient
      pluginId={pluginId}
      tokenKinds={tokenKinds}
      linkedKinds={linkedKinds}
      appName={appName}
    />
  )
}

/**
 * MCP Plugin - Client Entrypoint
 *
 * - Default export: the connected-assistants page, at /apps/mcp
 * - OAuthConnectPage: the connect page of the OAuth sign-in, at the design's oauthConnectPath
 */
'use client'

import { ConnectedAssistantsPage } from './client/assistants-page'
import { translations } from './translations'

export { OAuthConnectPage } from './client/connect-page'
export { translations }

export default function McpPluginApp(): React.ReactElement {
  return <ConnectedAssistantsPage />
}

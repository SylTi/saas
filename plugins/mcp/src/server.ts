/**
 * MCP Plugin - Server Entrypoint
 *
 * An MCP server for AI assistants. The plugin that declares the `issuer: "oauth"` token kind
 * listing the MCP endpoint answers the `mcp:tools` filter with its tools (docs/mcp.md).
 */

import { hookRegistry, pluginRegistry, type ServerPluginContext } from '@saas/plugins-core'
import { MCP_TOOLS_HOOK, type McpToolsFilterValue } from './contract.js'
import { buildCatalogue, type CatalogueResult } from './server/catalogue.js'
import { handleMcp, mcpNotAllowed, type McpHttpContext } from './server/handler.js'

export { MCP_TOOLS_HOOK } from './contract.js'
export type * from './contract.js'

let catalogue: Promise<CatalogueResult> | null = null

/**
 * The kind and the tools, read once every plugin has registered: at `app:boot`, or at the
 * first request when the boot hooks did not run.
 */
function loadCatalogue(): Promise<CatalogueResult> {
  catalogue ??= buildCatalogue(
    pluginRegistry.getActive().map(({ manifest }) => manifest),
    // No tenant: every listener answers, whichever tenants enabled its plugin
    () =>
      hookRegistry.applyFiltersForTenant<McpToolsFilterValue>(null, MCP_TOOLS_HOOK, {
        instructions: [],
        tools: [],
      })
  )
  return catalogue
}

const unavailable = {
  error: 'McpUnavailable',
  message: 'The MCP server is not configured: see the API logs',
} as const

export async function register({ routes, hooks }: ServerPluginContext): Promise<void> {
  hooks.registerAction('app:boot', async () => {
    const result = await loadCatalogue()
    if (!result.ok) {
      console.error(`[mcp] The MCP server is unavailable:\n- ${result.errors.join('\n- ')}`)
    }
  })

  await routes.post('/mcp', async (ctx) => {
    const http = ctx as unknown as McpHttpContext
    const result = await loadCatalogue()
    if (!result.ok) {
      return http.response.status(503).send(unavailable)
    }
    await handleMcp(result.catalogue, http)
  })
  await routes.get('/mcp', (ctx) => mcpNotAllowed(ctx as unknown as McpHttpContext))
  await routes.delete('/mcp', (ctx) => mcpNotAllowed(ctx as unknown as McpHttpContext))
}

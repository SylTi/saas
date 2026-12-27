/**
 * MCP Plugin - Server Entrypoint
 *
 * An MCP server for AI assistants. The plugin that declares the `issuer: "oauth"` token kind
 * listing the MCP endpoint answers the `mcp:tools` filter with its tools (docs/mcp.md).
 */

import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { hookRegistry, pluginRegistry, type ServerPluginContext } from '@saas/plugins-core'
import { MCP_TOOLS_HOOK, type McpToolsFilterValue } from './contract.js'
import { buildCatalogue, type CatalogueResult } from './server/catalogue.js'
import {
  handleMcp,
  isCatalogueToken,
  mcpNotAllowed,
  tokenRequired,
  type McpHttpContext,
} from './server/handler.js'
import { oauthUrls } from './server/oauth/config.js'
import { registerOAuthServer } from './server/oauth/routes.js'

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

/** Tells a client without a valid token where to sign in (RFC 9728, section 5.1) */
function challenge(): string | null {
  const urls = oauthUrls()
  return urls ? `Bearer resource_metadata="${urls.protectedResourceMetadata}"` : null
}

export async function register(context: ServerPluginContext): Promise<void> {
  const { routes, hooks, platformDb } = context
  if (!platformDb) {
    throw new Error('The mcp plugin needs the "core:db:platform" capability')
  }

  hooks.registerAction('app:boot', async () => {
    const result = await loadCatalogue()
    if (!result.ok) {
      console.error(`[mcp] The MCP server is unavailable:\n- ${result.errors.join('\n- ')}`)
    } else if (!oauthUrls()) {
      console.error('[mcp] The MCP server is unavailable: set APP_URL, the public URL of the API')
    }
  })

  const oauth = await registerOAuthServer({
    routes,
    jobs: context.jobs,
    platformDb,
    http: context.http,
    authTokens: context.authTokens,
    audit: context.audit,
    loadCatalogue,
  })

  await routes.post(
    '/mcp',
    async (ctx) => {
      const http = ctx as unknown as McpHttpContext
      const server = await oauth.server()
      if (!server) {
        return http.response.status(503).send(unavailable)
      }
      // The audience: only tokens of a grant for this MCP endpoint (RFC 8707)
      const token = http.authToken
      if (isCatalogueToken(server.catalogue, token)) {
        const resource = await server.grants.grantResource(
          { db: ctx.tenantDb as TransactionClientContract, ctx, tenantId: token.tenantId },
          token.id
        )
        if (resource !== server.urls.resource) {
          return http.response.status(401).send(tokenRequired)
        }
      }
      await handleMcp(server.catalogue, http)
    },
    { challenge, tokenOnly: true }
  )
  await routes.get('/mcp', (ctx) => mcpNotAllowed(ctx as unknown as McpHttpContext), {
    challenge,
    tokenOnly: true,
  })
  await routes.delete('/mcp', (ctx) => mcpNotAllowed(ctx as unknown as McpHttpContext), {
    challenge,
    tokenOnly: true,
  })
}

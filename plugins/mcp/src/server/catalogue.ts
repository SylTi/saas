import type { PluginAuthTokenKind, PluginManifest } from '@saas/plugins-core'
import type { McpToolDefinition, McpToolsFilterValue } from '../contract.js'

export const MCP_PLUGIN_ID = 'mcp'
/** The MCP endpoint, a route of this plugin that the OAuth kind lists */
export const MCP_ENDPOINT = `/api/v1/apps/${MCP_PLUGIN_ID}/mcp`

const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/
const ROUTE_KEY = /^(GET|POST|PUT|PATCH|DELETE) (\/\S*)$/

/** What the MCP server serves: the OAuth kind, the plugin that declares it, and the tools */
export interface McpCatalogue {
  /** Plugin that declares the kind */
  pluginId: string
  serverName: string
  serverVersion: string
  kind: PluginAuthTokenKind
  tools: McpToolDefinition[]
  instructions: string
}

export type CatalogueResult =
  { ok: true; catalogue: McpCatalogue } | { ok: false; errors: string[] }

/** The route of a kind that a route key names */
export function findKindRoute(
  kind: PluginAuthTokenKind,
  routeKey: string
): NonNullable<PluginAuthTokenKind['routes']>[number] | undefined {
  const match = ROUTE_KEY.exec(routeKey)
  return match
    ? kind.routes?.find(({ method, pattern }) => method === match[1] && pattern === match[2])
    : undefined
}

/**
 * The `issuer: "oauth"` kind that lists the MCP endpoint, among the manifests of the active
 * plugins. There must be exactly one.
 */
export function findMcpKind(
  manifests: PluginManifest[]
): { pluginId: string; manifest: PluginManifest; kind: PluginAuthTokenKind } | string {
  const found = manifests.flatMap((manifest) =>
    (manifest.authTokens?.kinds ?? [])
      .filter(
        (kind) =>
          kind.issuer === 'oauth' &&
          kind.routes?.some(({ method, pattern }) => method === 'POST' && pattern === MCP_ENDPOINT)
      )
      .map((kind) => ({ pluginId: manifest.pluginId, manifest, kind }))
  )
  if (found.length === 1) {
    return found[0]
  }
  const names = found.map(({ pluginId, kind }) => `${pluginId}/${kind.id}`).join(', ')
  return found.length === 0
    ? `No active plugin declares an authTokens kind with issuer "oauth" that lists POST ${MCP_ENDPOINT}`
    : `Several authTokens kinds list POST ${MCP_ENDPOINT}: ${names}. Keep one`
}

function checkTool(
  kind: PluginAuthTokenKind,
  tool: McpToolDefinition,
  names: Set<string>
): string[] {
  const label = `Tool ${JSON.stringify(tool?.name)}`
  if (!tool || typeof tool !== 'object') {
    return ['mcp:tools returned a tool that is not an object']
  }
  const errors: string[] = []
  if (typeof tool.name !== 'string' || !TOOL_NAME.test(tool.name)) {
    errors.push(`${label}: the name must be 1 to 64 letters, digits, _ or -`)
  } else if (names.has(tool.name)) {
    errors.push(`${label} is declared twice`)
  }
  names.add(tool.name)
  if (typeof tool.description !== 'string' || tool.description.trim() === '') {
    errors.push(`${label}: description is required`)
  }
  if (tool.inputSchema?.type !== 'object') {
    errors.push(`${label}: inputSchema must be a JSON Schema of type "object"`)
  }
  if (typeof tool.request !== 'function') {
    errors.push(`${label}: request must be a function`)
  }
  const route = findKindRoute(kind, tool.route)
  if (!route) {
    errors.push(`${label}: route "${tool.route}" is not a route of kind "${kind.id}"`)
  } else if (route.pattern === MCP_ENDPOINT) {
    errors.push(`${label}: route "${tool.route}" is the MCP endpoint`)
  }
  return errors
}

/**
 * The boot checks: every tool calls a route of the kind, and every route of the kind is called
 * by a tool or is the MCP endpoint itself.
 */
export function checkCatalogue(kind: PluginAuthTokenKind, tools: McpToolDefinition[]): string[] {
  const names = new Set<string>()
  const errors = tools.flatMap((tool) => checkTool(kind, tool, names))
  const used = new Set<string>(tools.map((tool) => tool?.route))
  for (const { method, pattern } of kind.routes ?? []) {
    if (pattern !== MCP_ENDPOINT && !used.has(`${method} ${pattern}`)) {
      errors.push(`Route "${method} ${pattern}" of kind "${kind.id}" is called by no tool`)
    }
  }
  return errors
}

/**
 * Build the catalogue from the active plugins and the answers to `mcp:tools`.
 */
export async function buildCatalogue(
  manifests: PluginManifest[],
  collectTools: () => Promise<McpToolsFilterValue>
): Promise<CatalogueResult> {
  const found = findMcpKind(manifests)
  if (typeof found === 'string') {
    return { ok: false, errors: [found] }
  }

  const value = await collectTools()
  const tools = Array.isArray(value?.tools) ? value.tools : []
  const errors = checkCatalogue(found.kind, tools)
  if (errors.length > 0) {
    return { ok: false, errors }
  }

  const instructions = Array.isArray(value.instructions) ? value.instructions : []
  return {
    ok: true,
    catalogue: {
      pluginId: found.pluginId,
      serverName: found.manifest.displayName ?? found.pluginId,
      serverVersion: found.manifest.version,
      kind: found.kind,
      tools,
      instructions: instructions.filter((line) => typeof line === 'string').join('\n\n'),
    },
  }
}

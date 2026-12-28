/**
 * The contract between the MCP plugin (SaasBackbone/plugin-mcp, which re-exports it as
 * `@plugins/mcp/contract`) and the plugins that expose tools to AI assistants through the
 * `mcp:tools` filter. It lives here so a plugin can offer tools without depending on the MCP
 * plugin: without it, nothing applies the filter. Types only, apart from the hook name.
 */

/** The filter hook through which a plugin adds its tools and server instructions */
export const MCP_TOOLS_HOOK = 'mcp:tools'

export type McpHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/**
 * One route of the OAuth kind, as `"<METHOD> <pattern>"`: the pattern exactly as the kind
 * lists it, e.g. `"GET /api/v1/apps/notes/notes/:id"`.
 */
export type McpRouteKey = `${McpHttpMethod} /${string}`

/** The REST request a tool call becomes */
export interface McpRestRequest {
  /** Values of the `:name` parameters of the route pattern */
  params?: Record<string, string | number>
  query?: Record<string, string | number | boolean>
  /** Sent as JSON */
  body?: unknown
}

/** Hints for the assistant, as MCP defines them */
export interface McpToolAnnotations {
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  openWorldHint?: boolean
}

/** JSON Schema of the arguments of a tool: an object */
export interface McpInputSchema {
  type: 'object'
  properties?: Record<string, unknown>
  required?: string[]
  additionalProperties?: boolean
  [keyword: string]: unknown
}

/**
 * One MCP tool. It calls one route of the OAuth kind with the caller's token, so the route
 * keeps every rule: role, tenant, validation. A token lists and calls only the tools whose
 * route scope it holds.
 */
export interface McpToolDefinition {
  /** Unique, 1 to 64 letters, digits, `_` or `-` */
  name: string
  title?: string
  description: string
  route: McpRouteKey
  inputSchema: McpInputSchema
  annotations?: McpToolAnnotations
  /**
   * The REST request for the arguments of a call. They are not validated against
   * `inputSchema`: the route validates what it receives.
   */
  request(args: Record<string, unknown>, context: { tenantId: number }): McpRestRequest
}

/** Value of the `mcp:tools` filter. Each listener appends to both lists and returns it */
export interface McpToolsFilterValue {
  /** Joined into the instructions the server sends when an assistant connects */
  instructions: string[]
  tools: McpToolDefinition[]
}

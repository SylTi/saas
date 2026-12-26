import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import type { McpToolDefinition } from '../contract.js'
import { findKindRoute, type McpCatalogue } from './catalogue.js'
import { MissingRouteParamError, type RestCaller, type RestResult } from './rest_caller.js'

// The tools/list and tools/call handlers are set on the low-level server so that a tool outside
// the token's scopes, though unlisted, answers TokenScopeMissing rather than "not found".

/** The verified token behind an MCP request, as the host's `ctx.authToken` has it */
export interface McpToken {
  tenantId: number
  scopes: readonly string[]
}

function json(value: unknown, isError?: true): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(value ?? null) }],
    ...(isError && { isError }),
  }
}

/** A 2xx answer gives its `data`, or the whole body; any other status is a tool error */
function toolResult({ status, body }: RestResult): CallToolResult {
  const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  if (status >= 200 && status < 300) return json('data' in fields ? fields.data : body)
  const { error, message, errors } = fields
  return json({ status, error, message, errors }, true)
}

function invalidArguments(message: string): CallToolResult {
  return json({ status: 422, error: 'ValidationError', message }, true)
}

function listed(tool: McpToolDefinition): Tool {
  return {
    name: tool.name,
    ...(tool.title && { title: tool.title }),
    description: tool.description,
    inputSchema: tool.inputSchema as Tool['inputSchema'],
    annotations: {
      ...(tool.title && { title: tool.title }),
      ...tool.annotations,
    },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function createMcpServer(
  catalogue: McpCatalogue,
  token: McpToken,
  call: RestCaller
): McpServer {
  const server = new McpServer(
    { name: catalogue.serverName, version: catalogue.serverVersion },
    {
      ...(catalogue.instructions && { instructions: catalogue.instructions }),
      capabilities: { tools: {} },
    }
  )
  const scopeOf = (tool: McpToolDefinition) => findKindRoute(catalogue.kind, tool.route)?.scope
  const opens = (tool: McpToolDefinition) => {
    const scope = scopeOf(tool)
    return scope === null || (scope !== undefined && token.scopes.includes(scope))
  }

  server.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: catalogue.tools.filter(opens).map(listed),
  }))

  server.server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const tool = catalogue.tools.find((candidate) => candidate.name === params.name)
    if (!tool) throw new McpError(ErrorCode.InvalidParams, `Unknown tool ${params.name}`)
    if (!opens(tool)) {
      const message = `This token lacks the ${scopeOf(tool)} scope`
      return json({ status: 403, error: 'TokenScopeMissing', message }, true)
    }
    const args = params.arguments ?? {}
    if (!isRecord(args)) return invalidArguments('The arguments must be an object')
    try {
      return toolResult(await call(tool.route, tool.request(args, { tenantId: token.tenantId })))
    } catch (error) {
      if (error instanceof MissingRouteParamError) return invalidArguments(error.message)
      throw error
    }
  })

  return server
}

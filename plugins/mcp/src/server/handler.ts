import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { PluginRequestAuthToken } from '@saas/plugins-core'
import type { McpCatalogue } from './catalogue.js'
import { createMcpServer } from './mcp_server.js'
import { restCaller, type RestCaller } from './rest_caller.js'

/** The part of the host's HTTP context the MCP endpoint reads */
export interface McpHttpContext {
  /** Set by the host when an auth token authenticated the request */
  authToken?: PluginRequestAuthToken
  request: {
    body(): unknown
    header(name: string): string | null | undefined
    completeUrl(includeQueryString?: boolean): string
    request: { rawHeaders: string[] }
  }
  response: {
    header(name: string, value: string): unknown
    status(code: number): { send(body: unknown): void }
  }
}

export const tokenRequired = {
  error: 'Unauthorized',
  message: 'A valid access token is required',
} as const

export const mcpBatchRefused = {
  jsonrpc: '2.0',
  id: null,
  error: { code: -32600, message: 'Send one JSON-RPC message per request' },
} as const

/** Whether the request's token is one of the OAuth kind the catalogue serves */
export function isCatalogueToken(
  catalogue: McpCatalogue,
  token: PluginRequestAuthToken | undefined
): token is PluginRequestAuthToken {
  return token?.pluginId === catalogue.pluginId && token.kind === catalogue.kind.id
}

/**
 * Serves one stateless MCP Streamable HTTP request for the token on `ctx.authToken`.
 * Session requests are refused.
 */
export async function handleMcp(
  catalogue: McpCatalogue,
  { authToken, request, response }: McpHttpContext,
  makeCaller: (authorization: string) => RestCaller = restCaller
): Promise<void> {
  if (!isCatalogueToken(catalogue, authToken)) {
    return response.status(401).send(tokenRequired)
  }
  // One message per request keeps each request to at most one tool call
  if (Array.isArray(request.body())) {
    return response.status(400).send(mcpBatchRefused)
  }
  const authorization = request.header('authorization')!
  const server = createMcpServer(catalogue, authToken, makeCaller(authorization))
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  try {
    // Raw headers: the host's JSON middleware rewrites `Accept`, which the transport checks
    const raw = request.request.rawHeaders
    const headers = new Headers()
    for (let i = 0; i < raw.length; i += 2) headers.append(raw[i], raw[i + 1])
    const answer = await transport.handleRequest(
      new Request(request.completeUrl(true), { method: 'POST', headers }),
      { parsedBody: request.body() }
    )
    answer.headers.forEach((value, name) => response.header(name, value))
    response.header('Cache-Control', 'private, no-store')
    response.status(answer.status).send(await answer.text())
  } finally {
    await server.close()
  }
}

/** GET and DELETE: the stateless transport has no stream or session to open or end */
export async function mcpNotAllowed({ response }: Pick<McpHttpContext, 'response'>): Promise<void> {
  response.header('Allow', 'POST')
  return response.status(405).send({ error: 'MethodNotAllowed', message: 'Use POST' })
}

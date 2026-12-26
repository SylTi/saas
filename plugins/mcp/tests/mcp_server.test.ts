import { afterEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { PluginAuthTokenKind } from '@saas/plugins-core'
import type { McpToolDefinition } from '../src/contract.js'
import { MCP_ENDPOINT, type McpCatalogue } from '../src/server/catalogue.js'
import { createMcpServer } from '../src/server/mcp_server.js'
import { fillPattern, loopbackOrigin, type RestCaller } from '../src/server/rest_caller.js'

const ITEMS = '/api/v1/apps/shop/items'

const kind: PluginAuthTokenKind = {
  id: 'assistant',
  title: 'Assistants',
  issuer: 'oauth',
  scopes: [
    { id: 'items:read', label: 'Read' },
    { id: 'items:write', label: 'Write' },
  ],
  routes: [
    { method: 'POST', pattern: MCP_ENDPOINT, scope: null },
    { method: 'GET', pattern: `${ITEMS}/:id`, scope: 'items:read' },
    { method: 'POST', pattern: ITEMS, scope: 'items:write' },
  ],
}

const tools: McpToolDefinition[] = [
  {
    name: 'get_item',
    title: 'Read an item',
    description: 'Read one item',
    route: `GET ${ITEMS}/:id`,
    inputSchema: { type: 'object', properties: { id: { type: 'integer' } } },
    annotations: { readOnlyHint: true },
    request: (args) => ({ params: { id: args.id as number } }),
  },
  {
    name: 'create_item',
    description: 'Create an item',
    route: `POST ${ITEMS}`,
    inputSchema: { type: 'object' },
    request: (args, { tenantId }) => ({ body: { ...args, tenantId } }),
  },
]

const catalogue: McpCatalogue = {
  pluginId: 'shop',
  serverName: 'Shop',
  serverVersion: '1.0.0',
  kind,
  tools,
  instructions: 'Use the shop tools.',
}

let client: Client | null = null

async function connect(scopes: string[], call: RestCaller): Promise<Client> {
  const server = createMcpServer(catalogue, { tenantId: 7, scopes }, call)
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(clientSide)
  return client
}

function text(result: Awaited<ReturnType<Client['callTool']>>): unknown {
  const [first] = result.content as Array<{ type: string; text: string }>
  return JSON.parse(first.text)
}

afterEach(async () => {
  await client?.close()
  client = null
})

describe('MCP server', () => {
  it('sends the instructions and lists only the tools the scopes open', async () => {
    const mcp = await connect(['items:read'], vi.fn())
    expect(mcp.getInstructions()).toBe('Use the shop tools.')
    const { tools: listed } = await mcp.listTools()
    expect(listed).toEqual([
      expect.objectContaining({
        name: 'get_item',
        title: 'Read an item',
        annotations: { title: 'Read an item', readOnlyHint: true },
      }),
    ])
  })

  it('lists every tool for a token with every scope', async () => {
    const mcp = await connect(['items:read', 'items:write'], vi.fn())
    expect((await mcp.listTools()).tools.map(({ name }) => name)).toEqual([
      'get_item',
      'create_item',
    ])
  })

  it('calls the route of a tool and answers its data', async () => {
    const call = vi.fn<RestCaller>().mockResolvedValue({ status: 201, body: { data: { id: 3 } } })
    const mcp = await connect(['items:write'], call)
    const result = await mcp.callTool({
      name: 'create_item',
      arguments: { name: 'Lamp' },
    })
    expect(call).toHaveBeenCalledWith(`POST ${ITEMS}`, {
      body: { name: 'Lamp', tenantId: 7 },
    })
    expect(result.isError).toBeUndefined()
    expect(text(result)).toEqual({ id: 3 })
  })

  it('answers a refused route as a tool error', async () => {
    const call = vi.fn<RestCaller>().mockResolvedValue({
      status: 404,
      body: { error: 'NotFound', message: 'No such item' },
    })
    const mcp = await connect(['items:read'], call)
    const result = await mcp.callTool({
      name: 'get_item',
      arguments: { id: 9 },
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toEqual({
      status: 404,
      error: 'NotFound',
      message: 'No such item',
    })
  })

  it('refuses a tool outside the scopes without calling its route', async () => {
    const call = vi.fn<RestCaller>()
    const mcp = await connect(['items:read'], call)
    const result = await mcp.callTool({ name: 'create_item', arguments: {} })
    expect(result.isError).toBe(true)
    expect(text(result)).toMatchObject({
      status: 403,
      error: 'TokenScopeMissing',
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('answers a missing route parameter as a validation error', async () => {
    const call = vi.fn<RestCaller>().mockImplementation(async (route, request) => {
      fillPattern(route.split(' ')[1], request.params)
      return { status: 200, body: {} }
    })
    const mcp = await connect(['items:read'], call)
    const result = await mcp.callTool({ name: 'get_item', arguments: {} })
    expect(text(result)).toMatchObject({
      status: 422,
      error: 'ValidationError',
    })
  })

  it('refuses an unknown tool', async () => {
    const mcp = await connect(['items:read'], vi.fn())
    await expect(mcp.callTool({ name: 'nope', arguments: {} })).rejects.toThrow(/Unknown tool/)
  })
})

describe('REST caller helpers', () => {
  it('fills and encodes the route parameters', () => {
    expect(fillPattern(`${ITEMS}/:id`, { id: 'a/b' })).toBe(`${ITEMS}/a%2Fb`)
    expect(() => fillPattern(`${ITEMS}/:id`, { id: '' })).toThrow(/:id/)
  })

  it('reaches the wildcard addresses through the loopback', () => {
    expect(loopbackOrigin('0.0.0.0', 3333)).toBe('http://127.0.0.1:3333')
    expect(loopbackOrigin('::', 3333)).toBe('http://[::1]:3333')
    expect(loopbackOrigin('localhost', 80)).toBe('http://localhost:80')
  })
})

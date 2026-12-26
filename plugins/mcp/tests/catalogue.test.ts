import { describe, expect, it } from 'vitest'
import type { PluginAuthTokenKind, PluginManifest } from '@saas/plugins-core'
import type { McpToolDefinition } from '../src/contract.js'
import {
  MCP_ENDPOINT,
  buildCatalogue,
  checkCatalogue,
  findMcpKind,
} from '../src/server/catalogue.js'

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
    { method: 'GET', pattern: ITEMS, scope: 'items:read' },
    { method: 'POST', pattern: ITEMS, scope: 'items:write' },
  ],
}

function tool(name: string, route: McpToolDefinition['route']): McpToolDefinition {
  return {
    name,
    description: `Tool ${name}`,
    route,
    inputSchema: { type: 'object' },
    request: () => ({}),
  }
}

const tools = [tool('list_items', `GET ${ITEMS}`), tool('create_item', `POST ${ITEMS}`)]

function manifest(pluginId: string, kinds: PluginAuthTokenKind[]): PluginManifest {
  return {
    pluginId,
    packageName: `@plugins/${pluginId}`,
    version: '2.1.0',
    tier: 'B',
    displayName: 'Shop',
    requestedCapabilities: [],
    authTokens: { kinds },
  } as PluginManifest
}

describe('findMcpKind', () => {
  it('finds the one oauth kind that lists the MCP endpoint', () => {
    const keys = { ...kind, id: 'keys', issuer: undefined }
    const found = findMcpKind([manifest('shop', [keys, kind]), manifest('other', [])])
    expect(typeof found === 'object' && `${found.pluginId}/${found.kind.id}`).toBe('shop/assistant')
  })

  it('needs an oauth kind: a key kind that lists the endpoint does not count', () => {
    const keys = { ...kind, issuer: undefined }
    expect(findMcpKind([manifest('shop', [keys])])).toMatch(/No active plugin declares/)
  })

  it('refuses two kinds that list the endpoint', () => {
    const found = findMcpKind([manifest('shop', [kind]), manifest('other', [kind])])
    expect(found).toMatch(/shop\/assistant, other\/assistant/)
  })
})

describe('checkCatalogue (boot checks)', () => {
  it('accepts tools that use every route of the kind', () => {
    expect(checkCatalogue(kind, tools)).toEqual([])
  })

  it('refuses a tool whose route the kind does not list', () => {
    const errors = checkCatalogue(kind, [...tools, tool('delete_item', `DELETE ${ITEMS}/:id`)])
    expect(errors).toEqual([
      `Tool "delete_item": route "DELETE ${ITEMS}/:id" is not a route of kind "assistant"`,
    ])
  })

  it('refuses a route of the kind that no tool calls', () => {
    expect(checkCatalogue(kind, [tools[0]])).toEqual([
      `Route "POST ${ITEMS}" of kind "assistant" is called by no tool`,
    ])
  })

  it('refuses a tool on the MCP endpoint itself', () => {
    const errors = checkCatalogue(kind, [...tools, tool('loop', `POST ${MCP_ENDPOINT}`)])
    expect(errors).toEqual([`Tool "loop": route "POST ${MCP_ENDPOINT}" is the MCP endpoint`])
  })

  it('refuses invalid and duplicate tools', () => {
    const invalid = {
      ...tool('bad name!', `GET ${ITEMS}`),
      description: ' ',
      inputSchema: { type: 'string' },
      request: 'nope',
    } as unknown as McpToolDefinition
    const errors = checkCatalogue(kind, [...tools, invalid, tool('list_items', `GET ${ITEMS}`)])
    expect(errors).toEqual([
      'Tool "bad name!": the name must be 1 to 64 letters, digits, _ or -',
      'Tool "bad name!": description is required',
      'Tool "bad name!": inputSchema must be a JSON Schema of type "object"',
      'Tool "bad name!": request must be a function',
      'Tool "list_items" is declared twice',
    ])
  })
})

describe('buildCatalogue', () => {
  it('names the server after the plugin of the kind and joins the instructions', async () => {
    const result = await buildCatalogue([manifest('shop', [kind])], async () => ({
      instructions: ['First.', 'Second.'],
      tools,
    }))
    expect(result.ok && result.catalogue).toMatchObject({
      pluginId: 'shop',
      serverName: 'Shop',
      serverVersion: '2.1.0',
      instructions: 'First.\n\nSecond.',
    })
  })

  it('reports the boot check errors without collecting tools when no kind is declared', async () => {
    let collected = false
    const result = await buildCatalogue([], async () => {
      collected = true
      return { instructions: [], tools }
    })
    expect(result.ok).toBe(false)
    expect(collected).toBe(false)
  })

  it('reports routes left without a tool', async () => {
    const result = await buildCatalogue([manifest('shop', [kind])], async () => ({
      instructions: [],
      tools: [],
    }))
    expect(!result.ok && result.errors).toHaveLength(2)
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginAuthTokenKind } from '@saas/plugins-core'
import type { McpCatalogue } from '../src/server/catalogue.js'

const client = {
  clientId: 'client-1',
  clientName: 'Client',
  clientUri: null,
  redirectUris: ['https://app.example.com/cb'],
}

vi.mock('../src/server/oauth/clients.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/server/oauth/clients.js')>()),
  createClientRegistry: () => ({
    find: async (clientId: string) => (clientId === client.clientId ? client : null),
    register: vi.fn(),
  }),
}))

import { registerOAuthServer, type OAuthServerDeps } from '../src/server/oauth/routes.js'

const kind: PluginAuthTokenKind = {
  id: 'assistant',
  title: 'Assistants',
  issuer: 'oauth',
  scopes: [
    {
      id: 'read',
      label: 'Read your notes',
      labelKey: { namespace: 'notes', key: 'scopes.read' },
      description: 'List and open notes',
      descriptionKey: { namespace: 'notes', key: 'scopes.readDescription' },
    },
    { id: 'write', label: 'Edit your notes', required: true },
  ],
  routes: [],
}

type Handler = (ctx: unknown) => Promise<void>

/** Register the routes and return the handler of `GET <path>` */
async function routeHandler(path: string): Promise<Handler> {
  const handlers = new Map<string, Handler>()
  const record =
    (method: string) =>
    async (routePath: string, handler: Handler): Promise<void> => {
      handlers.set(`${method} ${routePath}`, handler)
    }
  const catalogue = { pluginId: 'notes', kind } as unknown as McpCatalogue
  await registerOAuthServer({
    routes: {
      get: record('GET'),
      post: record('POST'),
      delete: record('DELETE'),
      wellKnown: record('WELL-KNOWN'),
    },
    jobs: { register: vi.fn() },
    loadCatalogue: async () => ({ ok: true, catalogue }),
  } as unknown as OAuthServerDeps)
  return handlers.get(`GET ${path}`)!
}

describe('GET /public/oauth/authorize/check', () => {
  const appUrl = process.env.APP_URL

  beforeEach(() => {
    process.env.APP_URL = 'https://api.example.com'
  })

  afterEach(() => {
    process.env.APP_URL = appUrl
  })

  it('sends the plain texts of each scope with their translation keys, or null', async () => {
    const check = await routeHandler('/public/oauth/authorize/check')
    const send = vi.fn()
    await check({
      request: {
        qs: () => ({
          response_type: 'code',
          client_id: 'client-1',
          redirect_uri: 'https://app.example.com/cb',
          code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
          code_challenge_method: 'S256',
        }),
      },
      response: { header: vi.fn(), status: () => ({ send }) },
      params: {},
    })

    expect(send.mock.calls[0][0].data.scopes).toEqual([
      {
        id: 'read',
        label: 'Read your notes',
        labelKey: { namespace: 'notes', key: 'scopes.read' },
        description: 'List and open notes',
        descriptionKey: { namespace: 'notes', key: 'scopes.readDescription' },
        required: false,
        defaultChecked: true,
      },
      {
        id: 'write',
        label: 'Edit your notes',
        labelKey: null,
        description: null,
        descriptionKey: null,
        required: true,
        defaultChecked: true,
      },
    ])
  })
})

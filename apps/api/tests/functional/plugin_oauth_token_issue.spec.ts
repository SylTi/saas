import { test } from '@japa/runner'
import request from 'supertest'
import type { HttpContext } from '@adonisjs/core/http'
import {
  PluginAuthTokenIssueError,
  hookRegistry,
  pluginRegistry,
  type PluginAuthTokensService,
  type PluginManifest,
} from '@saas/plugins-core'
import type Tenant from '#models/tenant'
import type User from '#models/user'
import { serverPluginManifests } from '@saas/config/plugins/server'
import { PluginCapabilityError } from '#exceptions/plugin_errors'
import { truncateAllTables } from '../bootstrap.js'
import { mountPluginFixture, setPluginEnabled } from './helpers/plugin_fixtures.js'
import {
  BASE_URL,
  createTenant,
  createUser,
  loginAndGetCookie,
} from './helpers/plugin_purchase_fixtures.js'

const OWNER = 'oauth-kind-owner'
const ISSUER = 'oauth-issuer'
const OTHER = 'oauth-other-issuer'
const ITEMS = `/api/v1/apps/${OWNER}/items`
const ENDPOINT = `/api/v1/apps/${ISSUER}/endpoint`

const ownerManifest: PluginManifest = {
  pluginId: OWNER,
  packageName: `@plugins/${OWNER}`,
  version: '1.0.0',
  tier: 'B',
  requestedCapabilities: [{ capability: 'app:routes', reason: 'Test' }],
  authTokens: {
    kinds: [
      {
        id: 'assistant',
        title: 'Assistants',
        issuer: 'oauth',
        scopes: [
          { id: 'base', label: 'Base', required: true },
          { id: 'items:read', label: 'Read' },
        ],
        routes: [
          { method: 'POST', pattern: ENDPOINT, scope: null },
          { method: 'GET', pattern: ITEMS, scope: 'items:read' },
        ],
      },
      {
        id: 'keys',
        title: 'Keys',
        scopes: [{ id: 'base', label: 'Base' }],
        routes: [{ method: 'GET', pattern: ITEMS, scope: null }],
      },
    ],
  },
}

function tierC(pluginId: string, capabilities: string[]): PluginManifest {
  return {
    pluginId,
    packageName: `@plugins/${pluginId}`,
    version: '1.0.0',
    tier: 'C',
    requestedCapabilities: ['app:routes', ...capabilities].map((capability) => ({
      capability: capability as PluginManifest['requestedCapabilities'][number]['capability'],
      reason: 'Test',
    })),
  }
}

function describe(ctx: unknown): void {
  const { authToken, response } = ctx as HttpContext
  response.ok({ authToken })
}

let issuer!: PluginAuthTokensService
let other!: PluginAuthTokensService
let withoutCapability!: PluginAuthTokensService

await mountPluginFixture(ownerManifest, async ({ routes }) => {
  await routes.get('/items', describe)
})
await mountPluginFixture(
  tierC(ISSUER, ['core:auth-tokens:issue']),
  async ({ routes, authTokens }) => {
    issuer = authTokens
    await routes.post('/endpoint', describe)
  }
)
await mountPluginFixture(tierC(OTHER, ['core:auth-tokens:issue']), ({ authTokens }) => {
  other = authTokens
})
await mountPluginFixture(tierC(`${OTHER}-bare`, []), ({ authTokens }) => {
  withoutCapability = authTokens
})

test.group('OAuth token kinds: authTokens.issue', (group) => {
  let tenant: Tenant
  let owner: User

  group.each.setup(async () => {
    await truncateAllTables()
    ;({ tenant, owner } = await createTenant())
    await setPluginEnabled(tenant, OWNER, true)
    await setPluginEnabled(tenant, ISSUER, true)
  })

  group.teardown(() => {
    for (const pluginId of [OWNER, ISSUER, OTHER, `${OTHER}-bare`]) {
      hookRegistry.removeAllPluginHooks(pluginId)
      pluginRegistry.unregister(pluginId)
    }
  })

  function input(overrides: Partial<Parameters<PluginAuthTokensService['issue']>[0]> = {}) {
    return {
      pluginId: OWNER,
      kind: 'assistant',
      tenantId: tenant.id,
      userId: owner.id,
      scopes: ['base', 'items:read'],
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      name: 'Assistant',
      metadata: { grantId: 'g1' },
      ...overrides,
    }
  }

  async function issueCode(
    service: PluginAuthTokensService,
    overrides: Parameters<typeof input>[0] = {}
  ): Promise<string> {
    try {
      await service.issue(input(overrides))
      return 'issued'
    } catch (error) {
      if (error instanceof PluginAuthTokenIssueError) return error.code
      if (error instanceof PluginCapabilityError) return error.code
      throw error
    }
  }

  test('the issued token calls the routes of its kind, those of the issuer included', async ({
    assert,
  }) => {
    const { token, tokenValue } = await issuer.issue(input())

    assert.equal(token.kind, 'assistant')
    assert.deepEqual(token.metadata, { grantId: 'g1' })
    assert.isNotNull(token.expiresAt)
    const items = await request(BASE_URL)
      .get(ITEMS)
      .set('Authorization', `Bearer ${tokenValue}`)
      .expect(200)
    assert.include(items.body.authToken, { pluginId: OWNER, kind: 'assistant', userId: owner.id })
    await request(BASE_URL).post(ENDPOINT).set('Authorization', `Bearer ${tokenValue}`).expect(200)
  })

  test('the core checks the scope of each route', async ({ assert }) => {
    const { tokenValue } = await issuer.issue(input({ scopes: ['base'] }))

    const response = await request(BASE_URL).get(ITEMS).set('Authorization', `Bearer ${tokenValue}`)
    assert.equal(response.status, 403)
    assert.equal(response.body.error, 'TokenScopeMissing')
  })

  test('refuses unknown or missing required scopes, non-members and other kinds', async ({
    assert,
  }) => {
    assert.equal(await issueCode(issuer, { scopes: ['items:read'] }), 'E_TOKEN_SCOPES')
    assert.equal(await issueCode(issuer, { scopes: ['base', 'items:write'] }), 'E_TOKEN_SCOPES')
    const stranger = await createUser()
    assert.equal(await issueCode(issuer, { userId: stranger.id }), 'E_TOKEN_OWNER')
    assert.equal(await issueCode(issuer, { kind: 'keys' }), 'E_TOKEN_KIND')
    assert.equal(await issueCode(issuer, { kind: 'unknown' }), 'E_TOKEN_KIND')
  })

  test('only the plugin whose routes the kind lists may issue it', async ({ assert }) => {
    assert.equal(await issueCode(other), 'E_TOKEN_KIND')
    assert.equal(await issueCode(withoutCapability), 'PLUGIN_CAPABILITY_DENIED')
  })

  test('POST /api/v1/auth-tokens refuses a kind that only OAuth sign-in issues', async ({
    assert,
  }) => {
    const cookie = await loginAndGetCookie(owner.email)
    const create = (kind: string, scopes: string[]) =>
      request(BASE_URL)
        .post('/api/v1/auth-tokens')
        .set('Cookie', cookie)
        .set('X-Tenant-ID', String(tenant.id))
        .send({ pluginId: OWNER, kind, name: 'Key', scopes })

    // The controller reads the manifests of the installed plugins, which a fixture is not
    const installed = serverPluginManifests[OWNER]
    serverPluginManifests[OWNER] = async () => ownerManifest
    try {
      const refused = await create('assistant', ['base', 'items:read'])
      assert.equal(refused.status, 400)
      assert.deepEqual(refused.body, {
        error: 'ValidationError',
        message: 'Tokens of kind "assistant" are only issued by OAuth sign-in',
      })

      await create('keys', ['base']).expect(201)
    } finally {
      if (installed) serverPluginManifests[OWNER] = installed
      else delete serverPluginManifests[OWNER]
    }
  })

  test('revokeIssued deletes the token, for the issuer only', async ({ assert }) => {
    const { token, tokenValue } = await issuer.issue(input())

    assert.isFalse(await other.revokeIssued({ tenantId: tenant.id, tokenId: token.id }))
    assert.isTrue(await issuer.revokeIssued({ tenantId: tenant.id, tokenId: token.id }))
    assert.isFalse(await issuer.revokeIssued({ tenantId: tenant.id, tokenId: token.id }))
    await request(BASE_URL).get(ITEMS).set('Authorization', `Bearer ${tokenValue}`).expect(401)
  })
})

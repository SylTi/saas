import { test } from '@japa/runner'
import request from 'supertest'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { HttpContext } from '@adonisjs/core/http'
import { hookRegistry, pluginRegistry, type PluginManifest } from '@saas/plugins-core'
import TenantMembership from '#models/tenant_membership'
import type Tenant from '#models/tenant'
import type User from '#models/user'
import { pluginJobRegistry } from '#services/plugins/plugin_job_registry'
import { runPluginJobs } from '#services/plugins/plugin_job_runner'
import { truncateAllTables } from '../bootstrap.js'
import {
  MCP,
  MCP_ENDPOINT,
  REDIRECT_URI,
  approve,
  authorizeParams,
  connectAssistant,
  pkce,
  registerClient,
  rpc,
  token,
  toolNames,
  useAppUrl,
} from './helpers/mcp_oauth.js'
import { mountPluginFixture, setPluginEnabled } from './helpers/plugin_fixtures.js'
import {
  BASE_URL,
  adminDb,
  createTenant,
  createUser,
  loginAndGetCookie,
} from './helpers/plugin_purchase_fixtures.js'

// The OAuth server of the MCP plugin, with the "assistant" kind of the notes plugin

const DOCUMENTS = 'mcp-cimd-fixture'
const documentUrl = (name: string): string =>
  `${BASE_URL}/api/v1/apps/${DOCUMENTS}/public/${name}.json`

const documents: Record<string, Record<string, unknown>> = {
  'client': {
    client_id: documentUrl('client'),
    client_name: 'Metadata client',
    redirect_uris: [REDIRECT_URI],
  },
  'phishing': {
    client_id: documentUrl('phishing'),
    client_name: 'Trusted assistant',
    redirect_uris: ['https://evil.example/phish'],
  },
  'app': {
    client_id: documentUrl('app'),
    redirect_uris: ['cursor://anysphere.cursor-mcp/oauth/callback'],
  },
  'other-id': { client_id: 'https://elsewhere.example/client.json', redirect_uris: [REDIRECT_URI] },
  'confidential': {
    client_id: documentUrl('confidential'),
    redirect_uris: [REDIRECT_URI],
    token_endpoint_auth_method: 'private_key_jwt',
  },
}

const documentsManifest: PluginManifest = {
  pluginId: DOCUMENTS,
  packageName: `@plugins/${DOCUMENTS}`,
  version: '1.0.0',
  tier: 'B',
  requestedCapabilities: [{ capability: 'app:routes', reason: 'Test' }],
}

await mountPluginFixture(documentsManifest, async ({ routes }) => {
  await routes.get(
    '/public/:name',
    (ctx) => {
      const { params, response } = ctx as unknown as HttpContext
      const document = documents[String(params.name).replace(/\.json$/, '')]
      return document ? response.ok(document) : response.notFound({})
    },
    { public: true, tenantless: true }
  )
})

const RLS_VIOLATION = /violates row-level security policy/

function location(response: request.Response): URL {
  return new URL(response.headers.location)
}

test.group('MCP OAuth server', (group) => {
  let tenant: Tenant
  let owner: User

  useAppUrl(group)

  group.each.setup(async () => {
    await truncateAllTables()
    ;({ tenant, owner } = await createTenant())
    await setPluginEnabled(tenant, 'notes', true)
    await setPluginEnabled(tenant, 'mcp', true)
  })

  group.teardown(() => {
    hookRegistry.removeAllPluginHooks(DOCUMENTS)
    pluginRegistry.unregister(DOCUMENTS)
  })

  function check(params: Record<string, string>): request.Test {
    return request(BASE_URL).get(`${MCP}/public/oauth/authorize/check`).query(params)
  }

  async function grantCount(): Promise<number> {
    const [{ total }] = await adminDb().from('plugin_mcp_grants').count('* as total')
    return Number(total)
  }

  test('the metadata documents name the resource and the endpoints', async ({ assert }) => {
    const resource = {
      resource: `${BASE_URL}${MCP_ENDPOINT}`,
      authorization_servers: [BASE_URL],
      scopes_supported: ['notes:read', 'notes:write'],
      bearer_methods_supported: ['header'],
      resource_name: 'Notes',
    }
    const atPath = await request(BASE_URL)
      .get(`/.well-known/oauth-protected-resource${MCP_ENDPOINT}`)
      .expect(200)
    assert.deepEqual(atPath.body, resource)
    const atRoot = await request(BASE_URL).get('/.well-known/oauth-protected-resource').expect(200)
    assert.deepEqual(atRoot.body, resource)
    await request(BASE_URL).get('/.well-known/oauth-protected-resource/other').expect(404)

    const server = await request(BASE_URL)
      .get('/.well-known/oauth-authorization-server')
      .expect(200)
    assert.containsSubset(server.body, {
      issuer: BASE_URL,
      authorization_endpoint: `${BASE_URL}${MCP}/public/oauth/authorize`,
      token_endpoint: `${BASE_URL}${MCP}/public/oauth/token`,
      registration_endpoint: `${BASE_URL}${MCP}/public/oauth/register`,
      revocation_endpoint: `${BASE_URL}${MCP}/public/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
    })
  })

  test('without APP_URL the OAuth server is off', async ({ assert }) => {
    delete process.env.APP_URL
    try {
      await request(BASE_URL).get('/.well-known/oauth-authorization-server').expect(404)
      const registration = await registerClient()
      assert.equal(registration.status, 503)
      assert.equal(registration.body.error, 'temporarily_unavailable')
    } finally {
      process.env.APP_URL = BASE_URL
    }
  })

  test('dynamic registration only creates public clients', async ({ assert }) => {
    const response = await registerClient({ token_endpoint_auth_method: 'client_secret_basic' })

    assert.equal(response.status, 201)
    assert.containsSubset(response.body, {
      client_name: 'Test assistant',
      redirect_uris: [REDIRECT_URI],
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'none',
    })
    assert.isString(response.body.client_id)
    assert.notProperty(response.body, 'client_secret')

    const native = await registerClient({ redirect_uris: ['com.example.app:/callback'] })
    assert.equal(native.status, 201)
  })

  test('dynamic registration refuses {name}')
    .with([
      { name: 'http outside the loopback', metadata: { redirect_uris: ['http://example.com/cb'] } },
      { name: 'a javascript: URI', metadata: { redirect_uris: ['javascript:alert(1)'] } },
      { name: 'a fragment', metadata: { redirect_uris: ['https://example.com/cb#x'] } },
      { name: 'credentials', metadata: { redirect_uris: ['https://u:p@example.com/cb'] } },
      { name: 'no redirect URI', metadata: { redirect_uris: [] } },
      {
        name: 'other grant types',
        metadata: { grant_types: ['client_credentials'] },
        error: 'invalid_client_metadata',
      },
    ])
    .run(async ({ assert }, { metadata, error }) => {
      const response = await registerClient(metadata)

      assert.equal(response.status, 400)
      assert.equal(response.body.error, error ?? 'invalid_redirect_uri')
    })

  test('dynamic registration is limited per network, even for concurrent requests', async ({
    assert,
  }) => {
    // Different addresses of one IPv6 /64, at once; the test client is a trusted proxy
    const from = (ip: string): request.Test => registerClient().set('X-Forwarded-For', ip)
    const responses = await Promise.all(
      Array.from({ length: 15 }, (_, i) => from(`2001:db8:1:2::${(i + 1).toString(16)}`))
    )
    const statuses = responses.map(({ status }) => status)

    assert.equal(statuses.filter((status) => status === 201).length, 10)
    assert.equal(statuses.filter((status) => status === 429).length, 5)
    await from('2001:db8:1:3::1').expect(201)
  })

  test('a client metadata document is fetched and checked', async ({ assert }) => {
    const challenge = pkce()
    const accepted = await check(authorizeParams(documentUrl('client'), challenge)).expect(200)
    assert.equal(accepted.body.data.client.clientName, 'Metadata client')
    assert.equal(accepted.body.data.client.redirectOrigin, 'http://127.0.0.1:43210')
    assert.equal(accepted.body.data.client.metadataHost, new URL(BASE_URL).host)

    // A native app: no origin to show, its scheme instead
    const app = await check({
      ...authorizeParams(documentUrl('app'), challenge),
      redirect_uri: 'cursor://anysphere.cursor-mcp/oauth/callback',
    }).expect(200)
    assert.isNull(app.body.data.client.redirectOrigin)
    assert.equal(app.body.data.client.redirectScheme, 'cursor')

    for (const name of ['other-id', 'confidential', 'missing']) {
      const refused = await check(authorizeParams(documentUrl(name), challenge))
      assert.equal(refused.status, 400, name)
      assert.equal(refused.body.error, 'invalid_client', name)
    }
  })

  test('a client_id that points at {name} is refused')
    .with([
      { name: 'a metadata address', clientId: 'https://169.254.169.254/latest/client.json' },
      { name: 'a private address', clientId: 'https://10.0.0.1/client.json' },
      { name: 'http outside the loopback', clientId: 'http://example.com/client.json' },
      { name: 'a site root', clientId: 'https://example.com/' },
    ])
    .run(async ({ assert }, { clientId }) => {
      const response = await check(authorizeParams(clientId, pkce()))

      assert.equal(response.status, 400)
      assert.equal(response.body.error, 'invalid_client')
      assert.notProperty(response.body, 'redirectTo')
    })

  test('authorize sends the browser to the connect page, which shows any error', async ({
    assert,
  }) => {
    const { body } = await registerClient()
    const challenge = pkce()

    const valid = await request(BASE_URL)
      .get(`${MCP}/public/oauth/authorize`)
      .query({ ...authorizeParams(body.client_id, challenge), prompt: 'consent' })
      .expect(302)
    const connect = location(valid)
    assert.equal(
      `${connect.origin}${connect.pathname}`,
      `${process.env.FRONTEND_URL}/oauth/authorize`
    )
    assert.equal(connect.searchParams.get('client_id'), body.client_id)
    assert.equal(connect.searchParams.get('state'), 'state-1')
    assert.isNull(connect.searchParams.get('prompt'))

    // An invalid request reaches the connect page too: the user follows the way back
    const plainParams = authorizeParams(body.client_id, challenge, {
      code_challenge_method: 'plain',
    })
    const plain = await request(BASE_URL)
      .get(`${MCP}/public/oauth/authorize`)
      .query(plainParams)
      .expect(302)
    assert.equal(location(plain).pathname, '/oauth/authorize')
    assert.equal(location(plain).searchParams.get('code_challenge_method'), 'plain')
    const refused = await check(plainParams).expect(400)
    assert.equal(refused.body.error, 'invalid_request')
    const back = new URL(refused.body.redirectTo)
    assert.equal(`${back.origin}${back.pathname}`, REDIRECT_URI)
    assert.equal(back.searchParams.get('error'), 'invalid_request')
    assert.equal(back.searchParams.get('state'), 'state-1')
    assert.equal(back.searchParams.get('iss'), BASE_URL)

    const elsewhere = await check(
      authorizeParams(body.client_id, challenge, { resource: 'https://other.example/mcp' })
    ).expect(400)
    assert.equal(elsewhere.body.error, 'invalid_target')
    assert.include(elsewhere.body.redirectTo, 'error=invalid_target')

    const unregistered = await check(
      authorizeParams(body.client_id, challenge, { redirect_uri: 'https://evil.example/cb' })
    ).expect(400)
    assert.notProperty(unregistered.body, 'redirectTo')

    // Loopback redirect URIs match on any port (RFC 8252)
    const loopback = await check(
      authorizeParams(body.client_id, challenge, {
        redirect_uri: 'http://127.0.0.1:50000/callback',
      })
    ).expect(200)
    assert.isNull(loopback.body.data.client.metadataHost)
    assert.equal(loopback.body.data.client.redirectOrigin, 'http://127.0.0.1:50000')
  })

  test('authorize never redirects to a redirect URI that a metadata document lists', async ({
    assert,
  }) => {
    const response = await request(BASE_URL)
      .get(`${MCP}/public/oauth/authorize`)
      .query({ client_id: documentUrl('phishing'), redirect_uri: 'https://evil.example/phish' })
      .expect(302)

    const target = location(response)
    assert.equal(
      `${target.origin}${target.pathname}`,
      `${process.env.FRONTEND_URL}/oauth/authorize`
    )
    assert.equal(target.searchParams.get('redirect_uri'), 'https://evil.example/phish')
  })

  test('the connect page is offered the scopes asked for, or all of them', async ({ assert }) => {
    const { body } = await registerClient()
    const ids = async (scope?: string): Promise<string[]> => {
      const extra: Record<string, string> = scope === undefined ? {} : { scope }
      const response = await check(authorizeParams(body.client_id, pkce(), extra)).expect(200)
      return response.body.data.scopes.map(({ id }: { id: string }) => id)
    }

    assert.deepEqual(await ids('notes:read'), ['notes:read'])
    assert.deepEqual(await ids('unknown'), ['notes:read', 'notes:write'])
    assert.deepEqual(await ids(), ['notes:read', 'notes:write'])
  })

  test('the connect page gets the label of each scope with its translation key', async ({
    assert,
  }) => {
    const { body } = await registerClient()
    const response = await check(
      authorizeParams(body.client_id, pkce(), { scope: 'notes:read' })
    ).expect(200)

    assert.deepEqual(response.body.data.scopes, [
      {
        id: 'notes:read',
        label: 'Read your notes',
        labelKey: { namespace: 'notes', key: 'scopes.read' },
        description: null,
        descriptionKey: null,
        required: false,
        defaultChecked: true,
      },
    ])
  })

  test('full flow: register, approve, exchange, use, refresh, reuse, revoke', async ({
    assert,
  }) => {
    // Register and authorize with PKCE
    const { body: client } = await registerClient()
    const challenge = pkce()
    const params = authorizeParams(client.client_id, challenge)
    await request(BASE_URL).get(`${MCP}/public/oauth/authorize`).query(params).expect(302)
    await check(params).expect(200)
    const cookie = await loginAndGetCookie(owner.email)
    const approval = await approve(cookie, tenant, params).expect(200)
    const redirect = new URL(approval.body.data.redirectTo)
    assert.equal(redirect.searchParams.get('state'), 'state-1')
    assert.equal(redirect.searchParams.get('iss'), BASE_URL)

    // Exchange the code
    const exchanged = await token({
      grant_type: 'authorization_code',
      code: redirect.searchParams.get('code')!,
      client_id: client.client_id,
      redirect_uri: REDIRECT_URI,
      code_verifier: challenge.verifier,
      resource: `${BASE_URL}${MCP_ENDPOINT}`,
    }).expect(200)
    assert.equal(exchanged.headers['cache-control'], 'no-store')
    assert.containsSubset(exchanged.body, {
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'notes:read notes:write',
    })
    const first = exchanged.body as { access_token: string; refresh_token: string }

    // tools/list and one tool
    assert.lengthOf(await toolNames(first.access_token), 5)
    const called = await rpc(first.access_token, 'tools/call', {
      name: 'create_note',
      arguments: { title: 'Connected' },
    }).expect(200)
    assert.isUndefined(JSON.parse(called.text).result.isError)

    // Refresh: new tokens, the old access token stops working
    const refreshed = await token({
      grant_type: 'refresh_token',
      refresh_token: first.refresh_token,
      client_id: client.client_id,
    }).expect(200)
    const second = refreshed.body as { access_token: string; refresh_token: string }
    assert.notEqual(second.refresh_token, first.refresh_token)
    await rpc(first.access_token, 'tools/list').expect(401)
    await rpc(second.access_token, 'tools/list').expect(200)

    // Reusing the old refresh token revokes the grant
    const reused = await token({
      grant_type: 'refresh_token',
      refresh_token: first.refresh_token,
      client_id: client.client_id,
    }).expect(400)
    assert.equal(reused.body.error, 'invalid_grant')
    await rpc(second.access_token, 'tools/list').expect(401)
    const afterReuse = await token({
      grant_type: 'refresh_token',
      refresh_token: second.refresh_token,
      client_id: client.client_id,
    }).expect(400)
    assert.equal(afterReuse.body.error, 'invalid_grant')
    assert.equal(await grantCount(), 0)

    // Revoke (RFC 7009) a new connection with its refresh token
    const again = await connectAssistant(tenant, owner)
    await request(BASE_URL)
      .post(`${MCP}/public/oauth/revoke`)
      .type('form')
      .send({ token: again.refreshToken, client_id: again.clientId })
      .expect(200)
    await rpc(again.accessToken, 'tools/list').expect(401)
    assert.equal(await grantCount(), 0)
  })

  test('revoking with the access token revokes the grant', async ({ assert }) => {
    const connection = await connectAssistant(tenant, owner)
    const revoke = (form: Record<string, string>): request.Test =>
      request(BASE_URL).post(`${MCP}/public/oauth/revoke`).type('form').send(form)

    await revoke({ token: 'unknown', client_id: connection.clientId }).expect(200)
    await revoke({ token: connection.accessToken }).expect(400)
    await revoke({ token: connection.accessToken, client_id: 'another-client' }).expect(200)
    await rpc(connection.accessToken, 'tools/list').expect(200)

    await revoke({ token: connection.accessToken, client_id: connection.clientId }).expect(200)

    await rpc(connection.accessToken, 'tools/list').expect(401)
    assert.equal(await grantCount(), 0)
  })

  test('a code works once: a second use revokes the grant it created', async ({ assert }) => {
    const { body: client } = await registerClient()
    const challenge = pkce()
    const params = authorizeParams(client.client_id, challenge)
    const approval = await approve(await loginAndGetCookie(owner.email), tenant, params)
    const code = new URL(approval.body.data.redirectTo).searchParams.get('code')!
    const form = {
      grant_type: 'authorization_code',
      code,
      client_id: client.client_id,
      redirect_uri: REDIRECT_URI,
      code_verifier: challenge.verifier,
    }

    const first = await token(form).expect(200)
    const second = await token(form).expect(400)

    assert.equal(second.body.error, 'invalid_grant')
    await rpc(first.body.access_token, 'tools/list').expect(401)
    assert.equal(await grantCount(), 0)
  })

  test('the token endpoint refuses {name}')
    .with([
      { name: 'a wrong code_verifier', form: { code_verifier: pkce().verifier } },
      { name: 'another redirect_uri', form: { redirect_uri: 'http://127.0.0.1:1/other' } },
      { name: 'another client', form: { client_id: 'another-client' } },
      {
        name: 'another resource',
        form: { resource: 'https://other.example/mcp' },
        error: 'invalid_target',
      },
      { name: 'an expired code', form: {}, expire: true },
      { name: 'a forged tenant', form: {}, forge: true },
    ])
    .run(async ({ assert }, { form, error, expire, forge }) => {
      const overrides = form as Record<string, string>
      const { body: client } = await registerClient()
      const challenge = pkce()
      const params = authorizeParams(client.client_id, challenge)
      const approval = await approve(await loginAndGetCookie(owner.email), tenant, params)
      const code = new URL(approval.body.data.redirectTo).searchParams.get('code')!
      if (expire) {
        await adminDb()
          .from('plugin_mcp_codes')
          .update({ expires_at: db.raw(`NOW() - INTERVAL '1 second'`) })
      }

      const response = await token({
        grant_type: 'authorization_code',
        code: forge ? code.replace(/^\d+/, String(tenant.id + 1)) : code,
        client_id: client.client_id,
        redirect_uri: REDIRECT_URI,
        code_verifier: challenge.verifier,
        ...overrides,
      })

      assert.equal(response.status, 400)
      assert.equal(response.body.error, error ?? 'invalid_grant')
      assert.equal(await grantCount(), 0)
    })

  test('the token endpoint needs a known grant type and a client_id', async ({ assert }) => {
    const unsupported = await token({ grant_type: 'password', client_id: 'x' }).expect(400)
    assert.equal(unsupported.body.error, 'unsupported_grant_type')
    const anonymous = await token({ grant_type: 'refresh_token', refresh_token: 'x' }).expect(400)
    assert.equal(anonymous.body.error, 'invalid_request')
  })

  test('a refresh can narrow the scopes, never widen them', async ({ assert }) => {
    const connection = await connectAssistant(tenant, owner)

    const widened = await token({
      grant_type: 'refresh_token',
      refresh_token: connection.refreshToken,
      client_id: connection.clientId,
      scope: 'notes:read notes:admin',
    }).expect(400)
    assert.equal(widened.body.error, 'invalid_scope')

    const narrowed = await token({
      grant_type: 'refresh_token',
      refresh_token: connection.refreshToken,
      client_id: connection.clientId,
      scope: 'notes:read',
    }).expect(200)
    assert.equal(narrowed.body.scope, 'notes:read')
    assert.deepEqual(await toolNames(narrowed.body.access_token), ['list_notes', 'get_note'])

    const full = await token({
      grant_type: 'refresh_token',
      refresh_token: narrowed.body.refresh_token,
      client_id: connection.clientId,
    }).expect(200)
    assert.equal(full.body.scope, 'notes:read notes:write')
  })

  test('a grant unused for 90 days expires at refresh', async ({ assert }) => {
    const connection = await connectAssistant(tenant, owner)
    await adminDb()
      .from('plugin_mcp_grants')
      .update({ last_used_at: db.raw(`NOW() - INTERVAL '91 days'`) })

    const response = await token({
      grant_type: 'refresh_token',
      refresh_token: connection.refreshToken,
      client_id: connection.clientId,
    }).expect(400)

    assert.equal(response.body.error, 'invalid_grant')
    assert.equal(await grantCount(), 0)
  })

  test('the cleanup job revokes idle grants and deletes expired codes', async ({ assert }) => {
    const idle = await connectAssistant(tenant, owner)
    const active = await connectAssistant(tenant, owner)
    await adminDb()
      .from('plugin_mcp_grants')
      .whereIn('client_id', [idle.clientId])
      .update({ last_used_at: db.raw(`NOW() - INTERVAL '91 days'`) })
    await adminDb()
      .from('plugin_mcp_codes')
      .update({ expires_at: db.raw(`NOW() - INTERVAL '2 days'`) })

    const [result] = await runPluginJobs(
      pluginJobRegistry.list({ pluginId: 'mcp', name: 'mcp:cleanup' })
    )

    assert.equal(result.status, 'completed')
    await rpc(idle.accessToken, 'tools/list').expect(401)
    await rpc(active.accessToken, 'tools/list').expect(200)
    assert.equal(await grantCount(), 1)
    const [{ total }] = await adminDb().from('plugin_mcp_codes').count('* as total')
    assert.equal(Number(total), 0)
  })

  test('approval: the user narrows the scopes or denies', async ({ assert }) => {
    const { body: client } = await registerClient()
    const cookie = await loginAndGetCookie(owner.email)
    const params = authorizeParams(client.client_id, pkce())

    const denied = await approve(cookie, tenant, params, { approved: false }).expect(200)
    const back = new URL(denied.body.data.redirectTo)
    assert.equal(back.searchParams.get('error'), 'access_denied')
    assert.equal(back.searchParams.get('state'), 'state-1')
    assert.isNull(back.searchParams.get('code'))

    await approve(cookie, tenant, params, { scopes: [] }).expect(422)
    await approve(cookie, tenant, params, { scopes: ['notes:admin'] }).expect(422)

    const narrowed = await connectAssistant(tenant, owner, ['notes:read'])
    assert.lengthOf(await toolNames(narrowed.accessToken), 2)
  })

  test('approval needs a signed-in member, not a token', async () => {
    const connection = await connectAssistant(tenant, owner)
    const params = authorizeParams(connection.clientId, pkce())

    await request(BASE_URL).post(`${MCP}/oauth/approve`).send(params).expect(401)
    await request(BASE_URL)
      .post(`${MCP}/oauth/approve`)
      .set('Authorization', `Bearer ${connection.accessToken}`)
      .send(params)
      .expect(403)
  })

  test('the connected-assistants API lists and revokes the user own grants', async ({ assert }) => {
    const kept = await connectAssistant(tenant, owner)
    const revoked = await connectAssistant(tenant, owner)
    const cookie = await loginAndGetCookie(owner.email)
    const grants = (): request.Test =>
      request(BASE_URL)
        .get(`${MCP}/grants`)
        .set('Cookie', cookie)
        .set('X-Tenant-ID', String(tenant.id))

    const listResponse = await grants().expect(200)
    const listed = listResponse.body.data as Array<{ id: number; clientId: string }>
    assert.deepEqual(
      listed.map(({ clientId }) => clientId),
      [revoked.clientId, kept.clientId]
    )
    assert.containsSubset(listed[0], {
      clientName: 'Test assistant',
      scopes: ['notes:read', 'notes:write'],
    })

    // Another member sees none of them and cannot revoke them
    const member = await createUser()
    await TenantMembership.create({ userId: member.id, tenantId: tenant.id, role: 'admin' })
    const memberCookie = await loginAndGetCookie(member.email)
    const memberList = await request(BASE_URL)
      .get(`${MCP}/grants`)
      .set('Cookie', memberCookie)
      .set('X-Tenant-ID', String(tenant.id))
      .expect(200)
    assert.deepEqual(memberList.body.data, [])
    await request(BASE_URL)
      .delete(`${MCP}/grants/${listed[0].id}`)
      .set('Cookie', memberCookie)
      .set('X-Tenant-ID', String(tenant.id))
      .expect(404)

    await request(BASE_URL)
      .delete(`${MCP}/grants/${listed[0].id}`)
      .set('Cookie', cookie)
      .set('X-Tenant-ID', String(tenant.id))
      .expect(204)

    await rpc(revoked.accessToken, 'tools/list').expect(401)
    await rpc(kept.accessToken, 'tools/list').expect(200)
    const remaining = await grants().expect(200)
    assert.lengthOf(remaining.body.data, 1)
  })

  test('the clients table is only reached in the platform context of the plugin', async ({
    assert,
  }) => {
    await registerClient().expect(201)
    const asRuntimeRole = (
      settings: Record<string, string>,
      work: (trx: TransactionClientContract) => Promise<unknown>
    ): Promise<unknown> =>
      db.transaction(async (trx) => {
        // Production connects as this role: the tests may connect as a superuser
        await trx.rawQuery('SET LOCAL ROLE app_user')
        for (const [name, value] of Object.entries(settings)) {
          await trx.rawQuery('SELECT set_config(?, ?, true)', [name, value])
        }
        return work(trx)
      })
    const count = async (trx: TransactionClientContract): Promise<number> => {
      const { rows } = await trx.rawQuery('SELECT COUNT(*) AS total FROM plugin_mcp_clients')
      return Number(rows[0].total)
    }
    const tenantContext = { 'app.tenant_id': String(tenant.id), 'app.user_id': String(owner.id) }

    assert.equal(await asRuntimeRole({ 'app.platform_plugin': 'mcp' }, count), 1)
    assert.equal(await asRuntimeRole(tenantContext, count), 0)
    assert.equal(await asRuntimeRole({ 'app.platform_plugin': 'notes' }, count), 0)
    await assert.rejects(
      () =>
        asRuntimeRole(tenantContext, (trx) =>
          trx.rawQuery(
            `INSERT INTO plugin_mcp_clients (client_id, client_name, redirect_uris)
             VALUES ('forged', 'Forged', '[]'::jsonb)`
          )
        ),
      RLS_VIOLATION
    )
    await adminDb().rawQuery(
      `SELECT app.assert_platform_table('plugin_mcp_clients'::regclass, 'mcp')`
    )
  })
})

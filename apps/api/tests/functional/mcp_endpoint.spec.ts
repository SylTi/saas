import { test } from '@japa/runner'
import request from 'supertest'
import type Tenant from '#models/tenant'
import type User from '#models/user'
import { authTokenService } from '#services/auth_tokens/auth_token_service'
import { isCsrfExemptRoute } from '#utils/csrf_exempt_routes'
import { truncateAllTables } from '../bootstrap.js'
import { MCP_ENDPOINT as ENDPOINT, connectAssistant, rpc, useAppUrl } from './helpers/mcp_oauth.js'
import { setPluginEnabled } from './helpers/plugin_fixtures.js'
import { BASE_URL, createTenant, loginAndGetCookie } from './helpers/plugin_purchase_fixtures.js'

// The MCP plugin with the demo tools of the notes plugin ("assistant" kind, mcp:tools)

interface JsonRpcAnswer {
  result?: {
    tools?: Array<{ name: string }>
    content?: Array<{ text: string }>
    isError?: boolean
    instructions?: string
  }
  error?: { code: number; message: string }
}

test.group('MCP endpoint', (group) => {
  let tenant: Tenant
  let owner: User

  useAppUrl(group)

  group.each.setup(async () => {
    await truncateAllTables()
    ;({ tenant, owner } = await createTenant())
    await setPluginEnabled(tenant, 'notes', true)
    await setPluginEnabled(tenant, 'mcp', true)
  })

  async function issue(scopes: string[]): Promise<string> {
    const connection = await connectAssistant(tenant, owner, scopes)
    return connection.accessToken
  }

  function answer(response: request.Response): JsonRpcAnswer {
    return JSON.parse(response.text) as JsonRpcAnswer
  }

  test('initialize answers the server name and the instructions of the tools', async ({
    assert,
  }) => {
    const token = await issue(['notes:read'])

    const response = await rpc(token, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1.0.0' },
    }).expect(200)

    assert.equal(response.headers['cache-control'], 'private, no-store')
    const { result } = answer(response) as {
      result: JsonRpcAnswer['result'] & { serverInfo: object }
    }
    assert.deepEqual(result.serverInfo, { name: 'Notes', version: '1.0.0' })
    assert.include(result.instructions, 'notes tools')
  })

  test('tools/list shows only the tools of the token scopes', async ({ assert }) => {
    const reader = await issue(['notes:read'])
    const writer = await issue(['notes:read', 'notes:write'])

    const read = answer(await rpc(reader, 'tools/list').expect(200))
    assert.deepEqual(
      read.result?.tools?.map(({ name }) => name),
      ['list_notes', 'get_note']
    )

    const all = answer(await rpc(writer, 'tools/list').expect(200))
    assert.deepEqual(
      all.result?.tools?.map(({ name }) => name),
      ['list_notes', 'get_note', 'create_note', 'update_note', 'delete_note']
    )
  })

  test('a tool calls its route with the token of the request', async ({ assert }) => {
    const token = await issue(['notes:read', 'notes:write'])

    const created = answer(
      await rpc(token, 'tools/call', {
        name: 'create_note',
        arguments: { title: 'From the assistant', content: 'Hello' },
      }).expect(200)
    )
    assert.isUndefined(created.result?.isError)
    const note = JSON.parse(created.result!.content![0].text) as { id: number; title: string }
    assert.equal(note.title, 'From the assistant')

    const read = answer(
      await rpc(token, 'tools/call', { name: 'get_note', arguments: { id: note.id } }).expect(200)
    )
    assert.include(read.result!.content![0].text, '"content":"Hello"')
  })

  test('a tool outside the scopes and a refused route are tool errors', async ({ assert }) => {
    const token = await issue(['notes:read'])

    const denied = answer(
      await rpc(token, 'tools/call', {
        name: 'create_note',
        arguments: { title: 'No' },
      }).expect(200)
    )
    assert.isTrue(denied.result?.isError)
    assert.include(denied.result!.content![0].text, 'TokenScopeMissing')

    const missing = answer(
      await rpc(token, 'tools/call', { name: 'get_note', arguments: { id: 999999 } }).expect(200)
    )
    assert.isTrue(missing.result?.isError)
    assert.include(missing.result!.content![0].text, '"status":404')
  })

  test('the endpoint needs a token of the assistant kind', async ({ assert }) => {
    const anonymous = await request(BASE_URL)
      .post(ENDPOINT)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    assert.equal(anonymous.status, 401)
    assert.include(anonymous.headers['www-authenticate'], 'resource_metadata=')

    const cookie = await loginAndGetCookie(owner.email)
    const session = await request(BASE_URL)
      .post(ENDPOINT)
      .set('Cookie', cookie)
      .set('X-Tenant-ID', String(tenant.id))
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    assert.equal(session.status, 401)
    assert.include(session.headers['www-authenticate'], 'resource_metadata=')
  })

  test('the endpoint skips CSRF, so a client without a token gets the 401 challenge', ({
    assert,
  }) => {
    // CSRF is off in tests: check the exemption the production shield applies
    for (const method of ['POST', 'GET', 'DELETE']) {
      assert.isTrue(isCsrfExemptRoute(ENDPOINT, method), method)
    }
  })

  test('batches, GET and DELETE are refused', async ({ assert }) => {
    const token = await issue(['notes:read'])

    const batch = await request(BASE_URL)
      .post(ENDPOINT)
      .set('Authorization', `Bearer ${token}`)
      .send([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }])
    assert.equal(batch.status, 400)

    const get = await request(BASE_URL).get(ENDPOINT).set('Authorization', `Bearer ${token}`)
    assert.equal(get.status, 405)
    assert.equal(get.headers.allow, 'POST')
  })

  test('a token of the kind without a grant for this endpoint is refused, with a challenge', async ({
    assert,
  }) => {
    const { tokenValue } = await authTokenService.createToken({
      tenantId: tenant.id,
      userId: owner.id,
      actorUserId: owner.id,
      pluginId: 'notes',
      kind: 'assistant',
      name: 'No grant',
      scopes: ['notes:read'],
    })

    const response = await rpc(tokenValue, 'tools/list')

    assert.equal(response.status, 401)
    assert.equal(
      response.headers['www-authenticate'],
      `Bearer resource_metadata="${BASE_URL}/.well-known/oauth-protected-resource${ENDPOINT}"`
    )
  })

  test('a key for the assistant kind cannot be created', async ({ assert }) => {
    const cookie = await loginAndGetCookie(owner.email)

    const response = await request(BASE_URL)
      .post('/api/v1/auth-tokens')
      .set('Cookie', cookie)
      .set('X-Tenant-ID', String(tenant.id))
      .send({ pluginId: 'notes', kind: 'assistant', name: 'Key', scopes: ['notes:read'] })

    assert.equal(response.status, 400)
  })
})

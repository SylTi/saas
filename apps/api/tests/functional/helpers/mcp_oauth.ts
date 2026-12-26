import { createHash, randomBytes } from 'node:crypto'
import request from 'supertest'
import type Tenant from '#models/tenant'
import type User from '#models/user'
import { BASE_URL, loginAndGetCookie } from './plugin_purchase_fixtures.js'

/** The MCP plugin, with the "assistant" kind and the tools of the notes plugin */
export const MCP = '/api/v1/apps/mcp'
export const MCP_ENDPOINT = `${MCP}/mcp`
export const REDIRECT_URI = 'http://127.0.0.1:43210/callback'

export interface Pkce {
  verifier: string
  challenge: string
}

export function pkce(): Pkce {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

/** The OAuth server reads APP_URL at each request: point it at the test server */
export function useAppUrl(group: { setup(fn: () => () => void): void }): void {
  group.setup(() => {
    const previous = process.env.APP_URL
    process.env.APP_URL = BASE_URL
    return () => {
      if (previous === undefined) delete process.env.APP_URL
      else process.env.APP_URL = previous
    }
  })
}

export function registerClient(metadata: Record<string, unknown> = {}): request.Test {
  return request(BASE_URL)
    .post(`${MCP}/public/oauth/register`)
    .send({ client_name: 'Test assistant', redirect_uris: [REDIRECT_URI], ...metadata })
}

export function authorizeParams(
  clientId: string,
  { challenge }: Pkce,
  extra: Record<string, string> = {}
): Record<string, string> {
  return {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'state-1',
    resource: `${BASE_URL}${MCP_ENDPOINT}`,
    ...extra,
  }
}

/** Approve an authorization request as a signed-in member, and read the redirect */
export function approve(
  cookie: string[],
  tenant: Tenant,
  params: Record<string, string>,
  body: Record<string, unknown> = {}
): request.Test {
  return request(BASE_URL)
    .post(`${MCP}/oauth/approve`)
    .set('Cookie', cookie)
    .set('X-Tenant-ID', String(tenant.id))
    .send({ ...params, approved: true, scopes: ['notes:read', 'notes:write'], ...body })
}

export function token(form: Record<string, string>): request.Test {
  return request(BASE_URL).post(`${MCP}/public/oauth/token`).type('form').send(form)
}

export interface Connection {
  clientId: string
  accessToken: string
  refreshToken: string
  pkce: Pkce
}

/** Register a client and run the whole authorization code flow */
export async function connectAssistant(
  tenant: Tenant,
  owner: User,
  scopes: string[] = ['notes:read', 'notes:write']
): Promise<Connection> {
  const registered = await registerClient()
  const clientId = registered.body.client_id as string
  const challenge = pkce()
  const params = authorizeParams(clientId, challenge)
  const approval = await approve(await loginAndGetCookie(owner.email), tenant, params, { scopes })
  const code = new URL(approval.body.data.redirectTo).searchParams.get('code')!
  const exchange = await token({
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_verifier: challenge.verifier,
  })
  if (exchange.status !== 200) {
    throw new Error(`Token exchange failed: ${exchange.status} ${exchange.text}`)
  }
  return {
    clientId,
    accessToken: exchange.body.access_token,
    refreshToken: exchange.body.refresh_token,
    pkce: challenge,
  }
}

/** One JSON-RPC request to the MCP endpoint */
export function rpc(accessToken: string, method: string, params: object = {}): request.Test {
  return request(BASE_URL)
    .post(MCP_ENDPOINT)
    .set('Authorization', `Bearer ${accessToken}`)
    .set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method, params })
}

/** The names of the tools an access token lists */
export async function toolNames(accessToken: string): Promise<string[]> {
  const response = await rpc(accessToken, 'tools/list').expect(200)
  const answer = JSON.parse(response.text) as { result: { tools: Array<{ name: string }> } }
  return answer.result.tools.map(({ name }) => name)
}

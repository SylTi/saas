import { describe, expect, it, vi } from 'vitest'
import type { PluginAuthTokenKind } from '@saas/plugins-core'
import { checkAuthorization, offeredScopes, redirectWith } from '../src/server/oauth/authorize.js'
import {
  isMetadataDocumentUrl,
  matchesRedirectUri,
  readClientMetadata,
  readMetadataDocument,
  redirectUriProblem,
  registrationNetwork,
  type ClientRegistry,
} from '../src/server/oauth/clients.js'
import { connectPageUrl, designConnectPath, oauthUrls } from '../src/server/oauth/config.js'
import { newTenantSecret, secretTenant, verifyPkce } from '../src/server/oauth/secrets.js'

const kind: PluginAuthTokenKind = {
  id: 'assistant',
  title: 'Assistants',
  issuer: 'oauth',
  scopes: [
    { id: 'base', label: 'Base', required: true },
    { id: 'read', label: 'Read' },
    { id: 'write', label: 'Write' },
  ],
  routes: [],
}

describe('registrationNetwork', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2::1', '2001:db8:1:2::/64'],
    ['2001:DB8:1:2:ffff:ffff:ffff:ffff', '2001:db8:1:2::/64'],
    ['2001:db8::1%eth0', '2001:db8:0:0::/64'],
    ['not an address', 'unknown'],
  ])('counts %s as %s', (ip, network) => {
    expect(registrationNetwork(ip)).toBe(network)
  })
})

describe('PKCE and secrets', () => {
  it('verifies the S256 example of RFC 7636', () => {
    const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'
    expect(verifyPkce('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk', challenge)).toBe(true)
    expect(verifyPkce('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXx', challenge)).toBe(false)
    expect(verifyPkce('short', challenge)).toBe(false)
    expect(verifyPkce(undefined, challenge)).toBe(false)
  })

  it('finds the tenant of codes, refresh tokens and access tokens', () => {
    expect(secretTenant(newTenantSecret(42))).toBe(42)
    expect(secretTenant(`7.${'a'.repeat(64)}`)).toBe(7)
    expect(secretTenant(`0.${'a'.repeat(43)}`)).toBeNull()
    expect(secretTenant(`99999999999.${'a'.repeat(43)}`)).toBeNull()
    expect(secretTenant('7.short')).toBeNull()
    expect(secretTenant(7)).toBeNull()
  })
})

describe('redirect URIs', () => {
  it.each([
    ['https://app.example.com/callback', null],
    ['http://127.0.0.1:3000/callback', null],
    ['http://localhost/callback', null],
    ['http://[::1]:8080/cb', null],
    ['com.example.app:/oauth', null],
    ['http://example.com/callback', 'may only use http on a loopback address'],
    ['javascript:alert(1)', 'may not use the javascript: scheme'],
    ['data:text/html,x', 'may not use the data: scheme'],
    ['https://example.com/cb#x', 'must not have a fragment'],
    ['https://user:pass@example.com/cb', 'must not contain credentials'],
    ['/relative', 'must be an absolute URL'],
  ])('%s', (uri, problem) => {
    expect(redirectUriProblem(uri)).toBe(problem)
  })

  it('matches the exact URI, or a loopback URI on any port', () => {
    const registered = ['https://app.example.com/cb', 'http://127.0.0.1:3000/cb']
    expect(matchesRedirectUri(registered, 'https://app.example.com/cb')).toBe(true)
    expect(matchesRedirectUri(registered, 'https://app.example.com/cb/')).toBe(false)
    expect(matchesRedirectUri(registered, 'http://127.0.0.1:51000/cb')).toBe(true)
    expect(matchesRedirectUri(registered, 'http://127.0.0.1:51000/other')).toBe(false)
    expect(matchesRedirectUri(registered, 'http://localhost:3000/cb')).toBe(false)
  })
})

describe('client metadata', () => {
  it('names a client without client_name after its redirect URI', () => {
    const result = readClientMetadata({ redirect_uris: ['https://app.example.com/cb'] })
    expect(result).toEqual({
      ok: true,
      client: {
        clientName: 'app.example.com',
        clientUri: null,
        redirectUris: ['https://app.example.com/cb'],
      },
    })
  })

  it.each([
    [{}, 'invalid_redirect_uri'],
    [{ redirect_uris: Array(11).fill('https://a.example/cb') }, 'invalid_redirect_uri'],
    [
      { redirect_uris: ['https://a.example/cb'], client_name: 'x'.repeat(201) },
      'invalid_client_metadata',
    ],
    [
      { redirect_uris: ['https://a.example/cb'], client_uri: 'http://a.example' },
      'invalid_client_metadata',
    ],
    [
      { redirect_uris: ['https://a.example/cb'], response_types: ['token'] },
      'invalid_client_metadata',
    ],
    ['not an object', 'invalid_client_metadata'],
  ])('refuses %j', (metadata, error) => {
    expect(readClientMetadata(metadata)).toMatchObject({ ok: false, error })
  })

  it('recognises the URL of a metadata document', () => {
    expect(isMetadataDocumentUrl('https://app.example.com/oauth/client.json', false)).toBe(true)
    expect(isMetadataDocumentUrl('https://app.example.com/', false)).toBe(false)
    expect(isMetadataDocumentUrl('https://app.example.com/a/../client.json', false)).toBe(false)
    expect(isMetadataDocumentUrl('https://app.example.com/client.json#x', false)).toBe(false)
    expect(isMetadataDocumentUrl('https://u:p@app.example.com/client.json', false)).toBe(false)
    expect(isMetadataDocumentUrl('http://app.example.com/client.json', true)).toBe(false)
    expect(isMetadataDocumentUrl('http://localhost:3333/client.json', false)).toBe(false)
    expect(isMetadataDocumentUrl('http://localhost:3333/client.json', true)).toBe(true)
    expect(isMetadataDocumentUrl('a1b2c3', true)).toBe(false)
  })

  it('reads a metadata document whose client_id is its URL', () => {
    const url = 'https://app.example.com/client.json'
    const document = {
      client_id: url,
      client_name: 'App',
      redirect_uris: ['https://app.example.com/cb'],
    }
    expect(readMetadataDocument(url, document)).toMatchObject({
      ok: true,
      client: { clientId: url },
    })
    expect(readMetadataDocument('https://other.example/c.json', document)).toMatchObject({
      ok: false,
    })
    expect(
      readMetadataDocument(url, { ...document, token_endpoint_auth_method: 'private_key_jwt' })
    ).toMatchObject({ ok: false })
  })
})

describe('authorization requests', () => {
  const client = {
    clientId: 'client-1',
    clientName: 'Client',
    clientUri: null,
    redirectUris: ['https://app.example.com/cb'],
  }
  const clients: ClientRegistry = {
    find: vi.fn(async (clientId: string) => (clientId === 'client-1' ? client : null)),
    register: vi.fn(),
  }
  const context = {
    clients,
    kind,
    issuer: 'https://api.example.com',
    resource: 'https://api.example.com/api/v1/apps/mcp/mcp',
  }
  const params = {
    response_type: 'code',
    client_id: 'client-1',
    redirect_uri: 'https://app.example.com/cb',
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    state: 'xyz',
  }

  it('accepts a request without resource for the MCP endpoint', async () => {
    const result = await checkAuthorization(params, context)
    expect(result).toMatchObject({
      ok: true,
      request: { client, state: 'xyz', resource: context.resource },
    })
  })

  it('never redirects for an unknown client or redirect URI', async () => {
    expect(await checkAuthorization({ ...params, client_id: 'nope' }, context)).toMatchObject({
      ok: false,
      redirectTo: null,
      error: 'invalid_client',
    })
    expect(
      await checkAuthorization({ ...params, redirect_uri: 'https://evil.example/cb' }, context)
    ).toMatchObject({ ok: false, redirectTo: null })
  })

  it.each([
    [{ response_type: 'token' }, 'unsupported_response_type'],
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge: undefined }, 'invalid_request'],
    [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
  ])('sends %j back to the client', async (changes, error) => {
    const result = await checkAuthorization({ ...params, ...changes }, context)
    expect(result.ok).toBe(false)
    const redirect = new URL((result as { redirectTo: string }).redirectTo)
    expect(redirect.searchParams.get('error')).toBe(error)
    expect(redirect.searchParams.get('state')).toBe('xyz')
    expect(redirect.searchParams.get('iss')).toBe('https://api.example.com')
  })

  it('offers the scopes asked for and the required ones, or all of them', () => {
    const ids = (scope: string | null): string[] => offeredScopes(kind, scope).map(({ id }) => id)
    expect(ids('read')).toEqual(['base', 'read'])
    expect(ids('read write other')).toEqual(['base', 'read', 'write'])
    expect(ids('other')).toEqual(['base', 'read', 'write'])
    expect(ids(null)).toEqual(['base', 'read', 'write'])
  })

  it('keeps the query of the redirect URI', () => {
    expect(redirectWith('https://app.example.com/cb?a=1', { code: 'c', state: null })).toBe(
      'https://app.example.com/cb?a=1&code=c'
    )
  })
})

describe('OAuth URLs', () => {
  it('are built on the origin of APP_URL', () => {
    expect(oauthUrls('https://app.example.com/ignored/')).toMatchObject({
      issuer: 'https://app.example.com',
      resource: 'https://app.example.com/api/v1/apps/mcp/mcp',
      protectedResourceMetadata:
        'https://app.example.com/.well-known/oauth-protected-resource/api/v1/apps/mcp/mcp',
      tokenEndpoint: 'https://app.example.com/api/v1/apps/mcp/public/oauth/token',
    })
  })

  it('are off without a usable APP_URL', () => {
    expect(oauthUrls(undefined)).toBeNull()
    expect(oauthUrls('not a url')).toBeNull()
    expect(oauthUrls('ftp://app.example.com')).toBeNull()
  })
})

describe('connect page', () => {
  it('is at the default path without a design, on FRONTEND_URL', () => {
    expect(designConnectPath()).toBe('/oauth/authorize')
    expect(connectPageUrl('/connect', 'https://app.example.com/')).toBe(
      'https://app.example.com/connect'
    )
    expect(connectPageUrl('/connect', undefined)).toBeNull()
  })
})

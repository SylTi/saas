import type { PluginAuthTokenKind, PluginAuthTokenScope } from '@saas/plugins-core'
import { matchesRedirectUri, type ClientRegistry, type OAuthClient } from './clients.js'
import { isS256Challenge } from './secrets.js'

/** A valid authorization request: what the connect page shows and the approval uses */
export interface AuthorizationRequest {
  client: OAuthClient
  redirectUri: string
  state: string | null
  codeChallenge: string
  resource: string
  /** Scopes of the kind offered to the user: those asked for, or all when none is known */
  scopes: PluginAuthTokenScope[]
}

export type AuthorizationCheck =
  | { ok: true; request: AuthorizationRequest }
  /** The client or the redirect URI is unknown: tell the user, never redirect */
  | { ok: false; redirectTo: null; error: string; description: string }
  /** Any other error goes back to the client */
  | { ok: false; redirectTo: string; error: string; description: string }

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

/** The redirect URI with OAuth parameters added to its query */
export function redirectWith(redirectUri: string, params: Record<string, string | null>): string {
  const url = new URL(redirectUri)
  for (const [name, value] of Object.entries(params)) {
    if (value !== null) url.searchParams.append(name, value)
  }
  return url.toString()
}

/** The scopes of the kind a request offers: those asked for and the required ones */
export function offeredScopes(
  kind: PluginAuthTokenKind,
  requested: string | null
): PluginAuthTokenScope[] {
  const asked = new Set((requested ?? '').split(' ').filter(Boolean))
  const known = kind.scopes.filter(({ id }) => asked.has(id))
  return known.length === 0
    ? kind.scopes
    : kind.scopes.filter(({ id, required }) => required === true || asked.has(id))
}

/**
 * Check the parameters of an authorization request (OAuth 2.1 with PKCE S256, RFC 8707).
 * The resource, when given, must be the MCP endpoint.
 */
export async function checkAuthorization(
  params: Record<string, unknown>,
  context: { clients: ClientRegistry; kind: PluginAuthTokenKind; issuer: string; resource: string }
): Promise<AuthorizationCheck> {
  const clientId = text(params.client_id)
  const client = clientId ? await context.clients.find(clientId) : null
  if (!client) {
    return { ok: false, redirectTo: null, error: 'invalid_client', description: 'Unknown client' }
  }
  const redirectUri = text(params.redirect_uri)
  if (!redirectUri || !matchesRedirectUri(client.redirectUris, redirectUri)) {
    return {
      ok: false,
      redirectTo: null,
      error: 'invalid_request',
      description: 'The redirect_uri is not registered for this client',
    }
  }

  const state = text(params.state)
  const refuse = (error: string, description: string): AuthorizationCheck => ({
    ok: false,
    error,
    description,
    redirectTo: redirectWith(redirectUri, {
      error,
      error_description: description,
      state,
      iss: context.issuer,
    }),
  })

  if (params.response_type !== 'code') {
    return refuse('unsupported_response_type', 'Only response_type=code is supported')
  }
  if (params.code_challenge_method !== 'S256' || !isS256Challenge(params.code_challenge)) {
    return refuse('invalid_request', 'PKCE with code_challenge_method=S256 is required')
  }
  const resource = params.resource === undefined ? context.resource : params.resource
  if (resource !== context.resource) {
    return refuse('invalid_target', `The resource must be ${context.resource}`)
  }

  return {
    ok: true,
    request: {
      client,
      redirectUri,
      state,
      codeChallenge: params.code_challenge,
      resource: context.resource,
      scopes: offeredScopes(context.kind, text(params.scope)),
    },
  }
}

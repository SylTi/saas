import { designRegistry } from '@saas/plugins-core'
import { MCP_ENDPOINT, MCP_PLUGIN_ID } from '../catalogue.js'

export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60
export const REFRESH_TOKEN_TTL_DAYS = 30
/** A grant whose tokens were not refreshed or used for this long expires */
export const GRANT_IDLE_DAYS = 90
export const CODE_TTL_SECONDS = 5 * 60
/** Dynamic client registrations accepted per IP address and hour */
export const REGISTRATIONS_PER_IP_HOUR = 10
/** Clients registered dynamically and not used for authorization for this long are deleted */
export const CLIENT_IDLE_DAYS = 90

export const DEFAULT_CONNECT_PATH = '/oauth/authorize'

const ROUTE_PREFIX = `/api/v1/apps/${MCP_PLUGIN_ID}`

/** The public addresses of the OAuth server and of the MCP endpoint */
export interface OAuthUrls {
  /** Origin of `APP_URL`: the authorization server and the MCP endpoint are on the API */
  issuer: string
  /** Canonical URI of the MCP endpoint (RFC 8707 resource, RFC 9728 resource) */
  resource: string
  protectedResourceMetadata: string
  authorizationEndpoint: string
  tokenEndpoint: string
  registrationEndpoint: string
  revocationEndpoint: string
}

/**
 * The addresses built from `APP_URL`, the public URL of the API. Null when it is not set or
 * not an http(s) URL: the OAuth server stays off.
 */
export function oauthUrls(appUrl: string | undefined = process.env.APP_URL): OAuthUrls | null {
  if (!appUrl) return null
  let url: URL
  try {
    url = new URL(appUrl)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null

  const issuer = url.origin
  const api = `${issuer}${ROUTE_PREFIX}`
  return {
    issuer,
    resource: `${issuer}${MCP_ENDPOINT}`,
    protectedResourceMetadata: `${issuer}/.well-known/oauth-protected-resource${MCP_ENDPOINT}`,
    authorizationEndpoint: `${api}/public/oauth/authorize`,
    tokenEndpoint: `${api}/public/oauth/token`,
    registrationEndpoint: `${api}/public/oauth/register`,
    revocationEndpoint: `${api}/public/oauth/revoke`,
  }
}

const CONNECT_PATH = /^\/[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*$/

/** `oauthConnectPath` of the main-app design, or the default */
export function designConnectPath(): string {
  const path = designRegistry.has() ? designRegistry.get().oauthConnectPath : undefined
  return typeof path === 'string' && CONNECT_PATH.test(path) ? path : DEFAULT_CONNECT_PATH
}

/** The connect page of the web app, where the user signs in and approves */
export function connectPageUrl(
  connectPath: string = designConnectPath(),
  frontendUrl: string | undefined = process.env.FRONTEND_URL
): string | null {
  if (!frontendUrl) return null
  return `${frontendUrl.replace(/\/+$/, '')}${connectPath}`
}

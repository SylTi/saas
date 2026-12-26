import { randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { PluginHttpService, PluginPlatformDb } from '@saas/plugins-core'
import { CLIENT_IDLE_DAYS, REGISTRATIONS_PER_IP_HOUR } from './config.js'

/** A client that may ask for an authorization: registered (RFC 7591) or a metadata document */
export interface OAuthClient {
  clientId: string
  clientName: string
  clientUri: string | null
  redirectUris: string[]
}

export type ClientMetadataError = 'invalid_redirect_uri' | 'invalid_client_metadata'

export type ClientMetadataResult =
  | { ok: true; client: Omit<OAuthClient, 'clientId'> }
  | { ok: false; error: ClientMetadataError; description: string }

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost'])
const REFUSED_SCHEMES = new Set([
  'about:',
  'blob:',
  'data:',
  'file:',
  'ftp:',
  'javascript:',
  'vbscript:',
  'ws:',
  'wss:',
])
const MAX_REDIRECT_URIS = 10
const MAX_URL_LENGTH = 2000
const MAX_NAME_LENGTH = 200

function parseUrl(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

function isLoopbackHttp(url: URL): boolean {
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)
}

/**
 * Why a redirect URI is refused, or null: https, http on a loopback address (RFC 8252), or the
 * private-use scheme of a native app. No fragment, no credentials.
 */
export function redirectUriProblem(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) {
    return `must be a URL of at most ${MAX_URL_LENGTH} characters`
  }
  const url = parseUrl(value)
  if (!url) return 'must be an absolute URL'
  if (value.includes('#')) return 'must not have a fragment'
  if (url.username || url.password) return 'must not contain credentials'
  if (url.protocol === 'https:' || isLoopbackHttp(url)) return null
  if (url.protocol === 'http:') return 'may only use http on a loopback address'
  if (REFUSED_SCHEMES.has(url.protocol)) return `may not use the ${url.protocol} scheme`
  return null
}

/**
 * Whether the redirect URI of a request is one of the client's: the same string, or, on a
 * loopback address over http, the same URI on any port (RFC 8252, section 7.3).
 */
export function matchesRedirectUri(registered: readonly string[], requested: string): boolean {
  if (registered.includes(requested)) return true
  const asked = parseUrl(requested)
  if (!asked || !isLoopbackHttp(asked)) return false
  return registered.some((candidate) => {
    const url = parseUrl(candidate)
    return (
      url !== null &&
      isLoopbackHttp(url) &&
      url.hostname === asked.hostname &&
      url.pathname === asked.pathname &&
      url.search === asked.search
    )
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(error: ClientMetadataError, description: string): ClientMetadataResult {
  return { ok: false, error, description }
}

/**
 * The client metadata shared by registrations (RFC 7591) and metadata documents. Only public
 * clients that use the authorization code with PKCE are served.
 */
export function readClientMetadata(metadata: unknown): ClientMetadataResult {
  if (!isRecord(metadata)) return invalid('invalid_client_metadata', 'Send a JSON object')

  const redirectUris = metadata.redirect_uris
  if (
    !Array.isArray(redirectUris) ||
    redirectUris.length === 0 ||
    redirectUris.length > MAX_REDIRECT_URIS
  ) {
    return invalid('invalid_redirect_uri', `redirect_uris must list 1 to ${MAX_REDIRECT_URIS} URIs`)
  }
  for (const uri of redirectUris) {
    const problem = redirectUriProblem(uri)
    if (problem) return invalid('invalid_redirect_uri', `${JSON.stringify(uri)} ${problem}`)
  }

  const { client_name: name, client_uri: clientUri } = metadata
  if (name !== undefined && (typeof name !== 'string' || name.length > MAX_NAME_LENGTH)) {
    return invalid(
      'invalid_client_metadata',
      `client_name must be at most ${MAX_NAME_LENGTH} characters`
    )
  }
  if (
    clientUri !== undefined &&
    (typeof clientUri !== 'string' ||
      clientUri.length > MAX_URL_LENGTH ||
      parseUrl(clientUri)?.protocol !== 'https:')
  ) {
    return invalid('invalid_client_metadata', 'client_uri must be an https URL')
  }

  const grantTypes = metadata.grant_types ?? ['authorization_code']
  if (
    !Array.isArray(grantTypes) ||
    !grantTypes.every((type) => type === 'authorization_code' || type === 'refresh_token')
  ) {
    return invalid(
      'invalid_client_metadata',
      'grant_types may only be authorization_code and refresh_token'
    )
  }
  const responseTypes = metadata.response_types ?? ['code']
  if (!Array.isArray(responseTypes) || !responseTypes.every((type) => type === 'code')) {
    return invalid('invalid_client_metadata', 'response_types may only be code')
  }

  const uris = redirectUris as string[]
  return {
    ok: true,
    client: {
      clientName: name?.trim() || new URL(uris[0]).host || new URL(uris[0]).protocol,
      clientUri: (clientUri as string | undefined) ?? null,
      redirectUris: uris,
    },
  }
}

/**
 * Whether a client_id is the URL of a client metadata document: https with a path, no
 * fragment, no credentials, no dot segments. Over http on a loopback address outside
 * production, like the host's outbound requests.
 */
export function isMetadataDocumentUrl(clientId: string, allowLoopbackHttp: boolean): boolean {
  if (clientId.length > MAX_URL_LENGTH || clientId.includes('#')) return false
  const url = parseUrl(clientId)
  if (!url || url.username || url.password || url.pathname === '/') return false
  if (/\/\.{1,2}(\/|$)/.test(clientId.slice(url.origin.length))) return false
  return url.protocol === 'https:' || (allowLoopbackHttp && isLoopbackHttp(url))
}

/**
 * The client a metadata document describes, or why it is refused. Its client_id must be the
 * URL it was fetched from, and it must be a public client.
 */
export function readMetadataDocument(
  clientId: string,
  document: unknown
): { ok: true; client: OAuthClient } | { ok: false; description: string } {
  if (!isRecord(document) || document.client_id !== clientId) {
    return { ok: false, description: 'The client_id of the document is not its URL' }
  }
  const method = document.token_endpoint_auth_method
  if (method !== undefined && method !== 'none') {
    return { ok: false, description: 'Only public clients (token_endpoint_auth_method "none")' }
  }
  const result = readClientMetadata(document)
  return result.ok
    ? { ok: true, client: { clientId, ...result.client } }
    : { ok: false, description: result.description }
}

type ClientRow = {
  client_id: string
  client_name: string
  client_uri: string | null
  redirect_uris: string[]
}

function fromRow(row: ClientRow): OAuthClient {
  return {
    clientId: row.client_id,
    clientName: row.client_name,
    clientUri: row.client_uri,
    redirectUris: row.redirect_uris,
  }
}

export class RegistrationLimitError extends Error {
  constructor() {
    super('Too many client registrations from this address: try again later')
    this.name = 'RegistrationLimitError'
  }
}

const DOCUMENT_TTL_MS = 5 * 60 * 1000
const MAX_CACHED_DOCUMENTS = 500
const DOCUMENT_MAX_BYTES = 5 * 1024
const DOCUMENT_TIMEOUT_MS = 5000

export interface ClientRegistry {
  /** The client of a client_id, or null when it is unknown or its document is refused */
  find(clientId: string): Promise<OAuthClient | null>
  /** Store a registration (RFC 7591) from an IP address */
  register(client: Omit<OAuthClient, 'clientId'>, ip: string): Promise<OAuthClient>
}

/**
 * The network a registration counts against: an IPv4 address, or the /64 of an IPv6 address,
 * which one client usually controls. An IPv4-mapped address counts as its IPv4 address. The
 * core groups the addresses of its rate limits the same way.
 */
export function registrationNetwork(ip: string): string {
  const address = ip.split('%')[0]
  const version = isIP(address)
  if (version === 0) return 'unknown'
  if (version === 4) return address
  // The URL parser gives the canonical compressed form, embedded IPv4 included
  const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1)
  const [head, tail] = canonical.split('::').map((part) => (part === '' ? [] : part.split(':')))
  const groups =
    tail === undefined
      ? head
      : [...head, ...Array.from({ length: 8 - head.length - tail.length }, () => '0'), ...tail]
  if (groups.slice(0, 6).join(':') === '0:0:0:0:0:ffff') {
    return groups
      .slice(6)
      .map((group) => Number.parseInt(group, 16))
      .flatMap((value) => [value >> 8, value & 0xff])
      .join('.')
  }
  return `${groups.slice(0, 4).join(':')}::/64`
}

export function createClientRegistry(deps: {
  platformDb: PluginPlatformDb
  http: PluginHttpService
  allowLoopbackHttp: boolean
  now?: () => number
}): ClientRegistry {
  const now = deps.now ?? Date.now
  const documents = new Map<string, { client: OAuthClient; expiresAt: number }>()

  function transaction<T>(callback: (db: TransactionClientContract) => Promise<T>): Promise<T> {
    return deps.platformDb.transaction((trx) => callback(trx as TransactionClientContract))
  }

  async function fetchDocument(clientId: string): Promise<OAuthClient | null> {
    const cached = documents.get(clientId)
    if (cached && cached.expiresAt > now()) return cached.client
    documents.delete(clientId)

    let body: unknown
    try {
      const response = await deps.http.request(clientId, {
        headers: { Accept: 'application/json' },
        timeoutMs: DOCUMENT_TIMEOUT_MS,
        maxResponseBytes: DOCUMENT_MAX_BYTES,
      })
      if (!response.ok || response.truncated) return null
      body = JSON.parse(response.body)
    } catch {
      return null
    }
    const result = readMetadataDocument(clientId, body)
    if (!result.ok) return null

    if (documents.size >= MAX_CACHED_DOCUMENTS) {
      documents.delete(documents.keys().next().value!)
    }
    documents.set(clientId, { client: result.client, expiresAt: now() + DOCUMENT_TTL_MS })
    return result.client
  }

  return {
    async find(clientId) {
      if (isMetadataDocumentUrl(clientId, deps.allowLoopbackHttp)) {
        return fetchDocument(clientId)
      }
      if (clientId.length > 64) return null
      const row = await transaction(async (db) => {
        const { rows } = await db.rawQuery<{ rows: ClientRow[] }>(
          `UPDATE plugin_mcp_clients SET last_used_at = NOW() WHERE client_id = ?
           RETURNING client_id, client_name, client_uri, redirect_uris`,
          [clientId]
        )
        return rows[0]
      })
      return row ? fromRow(row) : null
    },

    async register(client, ip) {
      const network = registrationNetwork(ip)
      return transaction(async (db) => {
        // One registration at a time per network, so concurrent requests cannot all pass
        await db.rawQuery('SELECT pg_advisory_xact_lock(hashtext(?))', [
          `plugin_mcp_register:${network}`,
        ])
        const { rows: counted } = await db.rawQuery<{ rows: Array<{ total: string }> }>(
          `SELECT COUNT(*) AS total FROM plugin_mcp_clients
           WHERE registration_ip = ? AND created_at > NOW() - INTERVAL '1 hour'`,
          [network]
        )
        if (Number(counted[0].total) >= REGISTRATIONS_PER_IP_HOUR) {
          throw new RegistrationLimitError()
        }
        await db.rawQuery(
          `DELETE FROM plugin_mcp_clients
           WHERE COALESCE(last_used_at, created_at) < NOW() - make_interval(days => ?)`,
          [CLIENT_IDLE_DAYS]
        )
        const { rows } = await db.rawQuery<{ rows: ClientRow[] }>(
          `INSERT INTO plugin_mcp_clients
             (client_id, client_name, client_uri, redirect_uris, registration_ip)
           VALUES (?, ?, NULLIF(?, ''), ?::jsonb, ?)
           RETURNING client_id, client_name, client_uri, redirect_uris`,
          [
            randomUUID(),
            client.clientName,
            client.clientUri ?? '',
            JSON.stringify(client.redirectUris),
            network,
          ]
        )
        return fromRow(rows[0])
      })
    },
  }
}

/**
 * MCP Plugin - API Client
 *
 * Self-contained, like the API clients of the other plugins.
 */

import type { TranslationRef } from '@saas/plugins-core'

const MCP = '/api/v1/apps/mcp'

export interface ConnectScope {
  id: string
  label: string
  /** Translation of the label: resolve it with translateDeclaredText() */
  labelKey: TranslationRef | null
  description: string | null
  descriptionKey: TranslationRef | null
  required: boolean
  defaultChecked: boolean
}

/** What the connect page shows for a valid authorization request */
export interface ConnectRequest {
  client: {
    clientId: string
    clientName: string
    clientUri: string | null
    /** The host that publishes the client metadata document, or null for a registered client */
    metadataHost: string | null
    /** Null when the redirect URI is the private-use scheme of a native app */
    redirectOrigin: string | null
    redirectScheme: string
  }
  kind: { title: string; description?: string }
  scopes: ConnectScope[]
}

export interface Workspace {
  id: number
  name: string
  isCurrentTenant: boolean
}

export interface Grant {
  id: number
  clientId: string
  clientName: string
  scopes: string[]
  createdAt: string
  lastUsedAt: string
}

/** An answer other than 2xx */
export class McpApiError extends Error {
  readonly status: number
  /** OAuth error code, such as invalid_client */
  readonly code: string | null
  /** Where to send the user back to the client, for errors the client must hear about */
  readonly redirectTo: string | null

  constructor(status: number, body: Record<string, unknown>) {
    const message = body.error_description ?? body.message ?? 'Request failed'
    super(typeof message === 'string' ? message : 'Request failed')
    this.name = 'McpApiError'
    this.status = status
    this.code = typeof body.error === 'string' ? body.error : null
    this.redirectTo = typeof body.redirectTo === 'string' ? body.redirectTo : null
  }
}

function getApiUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL
  if (configured && configured.trim().length > 0) {
    return configured.trim()
  }
  return process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3333'
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]+)`))
  return match ? decodeURIComponent(match[1]) : null
}

async function ensureXsrfToken(): Promise<string | null> {
  const existing = readCookie('XSRF-TOKEN')
  if (existing) return existing
  try {
    await fetch(`${getApiUrl()}/api/v1/auth/me`, { credentials: 'include' })
  } catch {
    // Best effort: the request below reports the failure
  }
  return readCookie('XSRF-TOKEN')
}

async function request<T>(
  method: 'GET' | 'POST' | 'DELETE',
  endpoint: string,
  options: { body?: unknown; tenantId?: string | null } = {}
): Promise<T> {
  const tenantId = options.tenantId === undefined ? readCookie('tenant_id') : options.tenantId
  const xsrfToken = method === 'GET' ? null : await ensureXsrfToken()
  const response = await fetch(`${getApiUrl()}${endpoint}`, {
    method,
    credentials: 'include',
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      ...(tenantId ? { 'X-Tenant-ID': tenantId } : {}),
      ...(xsrfToken ? { 'X-XSRF-TOKEN': xsrfToken } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  if (response.status === 204) {
    return undefined as T
  }
  const payload: unknown = await response.json().catch(() => ({}))
  const body =
    typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {}
  if (!response.ok) {
    throw new McpApiError(response.status, body)
  }
  return body.data as T
}

export const mcpApi = {
  checkAuthorization(query: Record<string, string>): Promise<ConnectRequest> {
    return request('GET', `${MCP}/public/oauth/authorize/check?${new URLSearchParams(query)}`, {
      tenantId: null,
    })
  },

  listWorkspaces(): Promise<Workspace[]> {
    return request('GET', '/api/v1/tenants', { tenantId: null })
  },

  /** The URL to send the browser to: back to the client, with a code or an error */
  async decide(
    tenantId: number,
    query: Record<string, string>,
    decision: { approved: boolean; scopes: string[] }
  ): Promise<string> {
    const { redirectTo } = await request<{ redirectTo: string }>('POST', `${MCP}/oauth/approve`, {
      body: { ...query, ...decision },
      tenantId: String(tenantId),
    })
    return redirectTo
  },

  listGrants(): Promise<Grant[]> {
    return request('GET', `${MCP}/grants`)
  },

  revokeGrant(id: number): Promise<void> {
    return request('DELETE', `${MCP}/grants/${id}`)
  },
}

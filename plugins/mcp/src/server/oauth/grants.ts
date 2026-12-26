import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type {
  PluginAuditService,
  PluginAuthTokenKind,
  PluginAuthTokensService,
  PluginHttpContext,
} from '@saas/plugins-core'
import type { AuthorizationRequest } from './authorize.js'
import {
  ACCESS_TOKEN_TTL_SECONDS,
  CODE_TTL_SECONDS,
  GRANT_IDLE_DAYS,
  REFRESH_TOKEN_TTL_DAYS,
} from './config.js'
import { hashSecret, newTenantSecret, verifyPkce } from './secrets.js'

/** What the token endpoint answers (RFC 6749, section 5.1) */
export interface TokenResponse {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  refresh_token: string
  scope: string
}

export type TokenError = 'invalid_grant' | 'invalid_scope' | 'invalid_target'

export type TokenOutcome =
  { ok: true; body: TokenResponse } | { ok: false; error: TokenError; description: string }

export type RevocationReason =
  'user' | 'revocation_endpoint' | 'refresh_token_reuse' | 'code_reuse' | 'idle'

/** A connected assistant, as the connected-assistants page lists it */
export interface GrantDTO {
  id: number
  clientId: string
  clientName: string
  scopes: string[]
  createdAt: string
  lastUsedAt: string
}

type GrantRow = {
  id: number
  tenant_id: number
  user_id: number
  client_id: string
  client_name: string
  scopes: string[]
  access_token_id: string | null
  last_used_at: Date
  created_at: Date
}

/** The tenant transaction and its context, from `platformDb.tenantTransaction()` or a route */
export interface TenantScope {
  db: TransactionClientContract
  ctx: PluginHttpContext
  tenantId: number
}

function failure(error: TokenError, description: string): TokenOutcome {
  return { ok: false, error, description }
}

const IDLE = `NOW() - make_interval(days => ${GRANT_IDLE_DAYS})`

export interface GrantStore {
  /** An authorization code for an approved request, valid for a few minutes */
  createCode(
    scope: TenantScope,
    userId: number,
    request: AuthorizationRequest,
    scopes: string[]
  ): Promise<string>
  /**
   * Exchange a code for a new grant and its tokens. A code works once: a second use revokes
   * the grant it created (RFC 6749, section 4.1.2).
   */
  exchangeCode(
    scope: TenantScope,
    input: {
      code: string
      clientId: unknown
      redirectUri: unknown
      verifier: unknown
      resource: unknown
    }
  ): Promise<TokenOutcome>
  /**
   * Rotate a refresh token: the old one stops working, and using it again revokes the grant.
   * `requested` may narrow the scopes of the new access token.
   */
  refresh(
    scope: TenantScope,
    input: { refreshToken: string; clientId: unknown; requested: string | null }
  ): Promise<TokenOutcome>
  /**
   * RFC 7009: revoke the grant of a refresh or access token issued to the client. False when
   * no grant matches.
   */
  revokeToken(scope: TenantScope, token: string, clientId: string): Promise<boolean>
  /** Revoke a grant of the user from the connected-assistants page */
  revokeUserGrant(scope: TenantScope, userId: number, grantId: number): Promise<boolean>
  /** The user's grants that have not expired, newest first */
  listUserGrants(scope: TenantScope, userId: number): Promise<GrantDTO[]>
  /**
   * The resource of the grant behind an access token, and mark the grant used (at most once
   * an hour). Null when the token belongs to no grant.
   */
  grantResource(scope: TenantScope, accessTokenId: string): Promise<string | null>
  /** Job: revoke idle grants and delete expired codes and refresh tokens */
  cleanup(scope: TenantScope): Promise<{ revoked: number }>
}

export function createGrantStore(deps: {
  authTokens: PluginAuthTokensService
  audit: PluginAuditService
  /** The plugin that declares the kind, and the kind */
  pluginId: string
  kind: PluginAuthTokenKind
}): GrantStore {
  const required = new Set(deps.kind.scopes.filter((scope) => scope.required).map(({ id }) => id))

  async function issueTokens(
    scope: TenantScope,
    grant: GrantRow,
    scopes: string[]
  ): Promise<TokenResponse> {
    const expiresAt = new Date(Date.now() + ACCESS_TOKEN_TTL_SECONDS * 1000).toISOString()
    const { token, tokenValue } = await deps.authTokens.issue({
      pluginId: deps.pluginId,
      kind: deps.kind.id,
      tenantId: scope.tenantId,
      userId: grant.user_id,
      scopes,
      expiresAt,
      name: grant.client_name,
      metadata: { grantId: grant.id },
    })
    const refreshToken = newTenantSecret(scope.tenantId)
    await scope.db.rawQuery(
      `INSERT INTO plugin_mcp_refresh_tokens (tenant_id, grant_id, token_hash, expires_at)
       VALUES (?, ?, ?, NOW() + make_interval(days => ?))`,
      [scope.tenantId, grant.id, hashSecret(refreshToken), REFRESH_TOKEN_TTL_DAYS]
    )
    await scope.db.rawQuery(
      `UPDATE plugin_mcp_grants
       SET access_token_id = ?, access_token_hash = ?, last_used_at = NOW()
       WHERE id = ?`,
      [token.id, hashSecret(tokenValue), grant.id]
    )
    return {
      access_token: tokenValue,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: refreshToken,
      scope: scopes.join(' '),
    }
  }

  async function revokeGrant(
    scope: TenantScope,
    grant: GrantRow,
    reason: RevocationReason
  ): Promise<void> {
    if (grant.access_token_id) {
      await deps.authTokens.revokeIssued({
        tenantId: scope.tenantId,
        tokenId: grant.access_token_id,
      })
    }
    // Its codes and refresh tokens go with it
    await scope.db.rawQuery('DELETE FROM plugin_mcp_grants WHERE id = ?', [grant.id])
    await deps.audit.record(scope.ctx, {
      action: 'mcp.grant.revoked',
      resourceType: 'mcp_grant',
      resourceId: grant.id,
      metadata: {
        reason,
        userId: grant.user_id,
        clientId: grant.client_id,
        clientName: grant.client_name,
      },
    })
  }

  async function findGrant(
    scope: TenantScope,
    where: string,
    value: string | number
  ): Promise<GrantRow | undefined> {
    const { rows } = await scope.db.rawQuery<{ rows: GrantRow[] }>(
      `SELECT * FROM plugin_mcp_grants WHERE ${where} FOR UPDATE`,
      [value]
    )
    return rows[0]
  }

  return {
    async createCode(
      scope: TenantScope,
      userId: number,
      request: AuthorizationRequest,
      scopes: string[]
    ): Promise<string> {
      const code = newTenantSecret(scope.tenantId)
      await scope.db.rawQuery(
        `INSERT INTO plugin_mcp_codes
           (tenant_id, user_id, client_id, client_name, redirect_uri, resource, scopes,
            code_challenge, code_hash, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, string_to_array(?, ' '), ?, ?, NOW() + make_interval(secs => ?))`,
        [
          scope.tenantId,
          userId,
          request.client.clientId,
          request.client.clientName,
          request.redirectUri,
          request.resource,
          scopes.join(' '),
          request.codeChallenge,
          hashSecret(code),
          CODE_TTL_SECONDS,
        ]
      )
      return code
    },

    async exchangeCode(
      scope: TenantScope,
      input: {
        code: string
        clientId: unknown
        redirectUri: unknown
        verifier: unknown
        resource: unknown
      }
    ): Promise<TokenOutcome> {
      const { rows } = await scope.db.rawQuery<{
        rows: Array<{
          id: number
          user_id: number
          client_id: string
          client_name: string
          redirect_uri: string
          resource: string
          scopes: string[]
          code_challenge: string
          expired: boolean
          used_at: Date | null
          grant_id: number | null
        }>
      }>(
        `SELECT *, expires_at <= NOW() AS expired FROM plugin_mcp_codes
         WHERE code_hash = ? FOR UPDATE`,
        [hashSecret(input.code)]
      )
      const code = rows[0]
      if (!code) return failure('invalid_grant', 'Unknown authorization code')
      if (code.used_at) {
        const grant = code.grant_id ? await findGrant(scope, 'id = ?', code.grant_id) : undefined
        if (grant) await revokeGrant(scope, grant, 'code_reuse')
        return failure('invalid_grant', 'The authorization code was already used')
      }
      if (code.expired) return failure('invalid_grant', 'The authorization code expired')
      if (input.clientId !== code.client_id || input.redirectUri !== code.redirect_uri) {
        return failure('invalid_grant', 'The code was issued to another client or redirect_uri')
      }
      if (input.resource !== undefined && input.resource !== code.resource) {
        return failure('invalid_target', `The resource must be ${code.resource}`)
      }
      if (!verifyPkce(input.verifier, code.code_challenge)) {
        return failure('invalid_grant', 'The code_verifier does not match the code_challenge')
      }

      const { rows: created } = await scope.db.rawQuery<{ rows: GrantRow[] }>(
        `INSERT INTO plugin_mcp_grants
           (tenant_id, user_id, client_id, client_name, redirect_uri, resource, scopes)
         VALUES (?, ?, ?, ?, ?, ?, string_to_array(?, ' '))
         RETURNING *`,
        [
          scope.tenantId,
          code.user_id,
          code.client_id,
          code.client_name,
          code.redirect_uri,
          code.resource,
          code.scopes.join(' '),
        ]
      )
      const grant = created[0]
      const body = await issueTokens(scope, grant, code.scopes)
      await scope.db.rawQuery(
        'UPDATE plugin_mcp_codes SET used_at = NOW(), grant_id = ? WHERE id = ?',
        [grant.id, code.id]
      )
      await deps.audit.record(scope.ctx, {
        action: 'mcp.grant.created',
        resourceType: 'mcp_grant',
        resourceId: grant.id,
        metadata: {
          userId: grant.user_id,
          clientId: grant.client_id,
          clientName: grant.client_name,
          scopes: grant.scopes,
        },
      })
      return { ok: true, body }
    },

    async refresh(
      scope: TenantScope,
      input: { refreshToken: string; clientId: unknown; requested: string | null }
    ): Promise<TokenOutcome> {
      const { rows } = await scope.db.rawQuery<{
        rows: Array<{ id: number; grant_id: number; used_at: Date | null; expired: boolean }>
      }>(
        `SELECT id, grant_id, used_at, expires_at <= NOW() AS expired
         FROM plugin_mcp_refresh_tokens WHERE token_hash = ? FOR UPDATE`,
        [hashSecret(input.refreshToken)]
      )
      const token = rows[0]
      const grant = token ? await findGrant(scope, 'id = ?', token.grant_id) : undefined
      if (!token || !grant) return failure('invalid_grant', 'Unknown refresh token')
      if (input.clientId !== grant.client_id) {
        return failure('invalid_grant', 'The refresh token was issued to another client')
      }
      if (token.used_at) {
        await revokeGrant(scope, grant, 'refresh_token_reuse')
        return failure(
          'invalid_grant',
          'The refresh token was already used: the access was revoked'
        )
      }
      if (token.expired) return failure('invalid_grant', 'The refresh token expired')
      const { rows: idle } = await scope.db.rawQuery<{ rows: Array<{ idle: boolean }> }>(
        `SELECT last_used_at < ${IDLE} AS idle FROM plugin_mcp_grants WHERE id = ?`,
        [grant.id]
      )
      if (idle[0].idle) {
        await revokeGrant(scope, grant, 'idle')
        return failure('invalid_grant', 'The access expired')
      }

      let scopes = grant.scopes
      if (input.requested !== null) {
        const asked = input.requested.split(' ').filter(Boolean)
        if (asked.some((id) => !grant.scopes.includes(id))) {
          return failure('invalid_scope', 'A requested scope was not granted')
        }
        scopes = grant.scopes.filter((id) => asked.includes(id) || required.has(id))
      }

      await scope.db.rawQuery('UPDATE plugin_mcp_refresh_tokens SET used_at = NOW() WHERE id = ?', [
        token.id,
      ])
      if (grant.access_token_id) {
        await deps.authTokens.revokeIssued({
          tenantId: scope.tenantId,
          tokenId: grant.access_token_id,
        })
      }
      return { ok: true, body: await issueTokens(scope, grant, scopes) }
    },

    async revokeToken(scope: TenantScope, token: string, clientId: string): Promise<boolean> {
      const hash = hashSecret(token)
      const grant =
        (await findGrant(
          scope,
          'id = (SELECT grant_id FROM plugin_mcp_refresh_tokens WHERE token_hash = ?)',
          hash
        )) ?? (await findGrant(scope, 'access_token_hash = ?', hash))
      if (!grant || grant.client_id !== clientId) return false
      await revokeGrant(scope, grant, 'revocation_endpoint')
      return true
    },

    async revokeUserGrant(scope: TenantScope, userId: number, grantId: number): Promise<boolean> {
      const grant = await findGrant(scope, 'id = ?', grantId)
      if (!grant || grant.user_id !== userId) return false
      await revokeGrant(scope, grant, 'user')
      return true
    },

    async listUserGrants(scope: TenantScope, userId: number): Promise<GrantDTO[]> {
      const { rows } = await scope.db.rawQuery<{ rows: GrantRow[] }>(
        `SELECT * FROM plugin_mcp_grants
         WHERE user_id = ? AND last_used_at >= ${IDLE}
         ORDER BY created_at DESC, id DESC`,
        [userId]
      )
      return rows.map((row) => ({
        id: row.id,
        clientId: row.client_id,
        clientName: row.client_name,
        scopes: row.scopes,
        createdAt: row.created_at.toISOString(),
        lastUsedAt: row.last_used_at.toISOString(),
      }))
    },

    async grantResource(scope: TenantScope, accessTokenId: string): Promise<string | null> {
      const { rows } = await scope.db.rawQuery<{ rows: Array<{ resource: string }> }>(
        `SELECT resource FROM plugin_mcp_grants WHERE access_token_id = ?`,
        [accessTokenId]
      )
      if (!rows[0]) return null
      await scope.db.rawQuery(
        `UPDATE plugin_mcp_grants SET last_used_at = NOW()
         WHERE access_token_id = ? AND last_used_at < NOW() - INTERVAL '1 hour'`,
        [accessTokenId]
      )
      return rows[0].resource
    },

    async cleanup(scope: TenantScope): Promise<{ revoked: number }> {
      const { rows } = await scope.db.rawQuery<{ rows: GrantRow[] }>(
        `SELECT * FROM plugin_mcp_grants WHERE last_used_at < ${IDLE} LIMIT 200 FOR UPDATE`
      )
      for (const grant of rows) {
        await revokeGrant(scope, grant, 'idle')
      }
      await scope.db.rawQuery(
        `DELETE FROM plugin_mcp_codes WHERE expires_at < NOW() - INTERVAL '1 day'`
      )
      await scope.db.rawQuery(`DELETE FROM plugin_mcp_refresh_tokens WHERE expires_at < NOW()`)
      return { revoked: rows.length }
    },
  }
}

import type { HttpContext } from '@adonisjs/core/http'
import {
  authTokenService,
  AuthTokenPolicyViolationError,
} from '#services/auth_tokens/auth_token_service'
import { createAuthTokenValidator } from '#validators/auth_tokens'
import { isOAuthKind } from '#services/auth_tokens/oauth_token_issuer'
import { loadPluginManifest } from '@saas/config/plugins/server'
import type { PluginAuthTokenKind } from '@saas/plugins-core'
import { TENANT_ROLES } from '#constants/roles'
import Tenant from '#models/tenant'
import { tenantQuotaService } from '#services/tenant_quota_service'

function isPrivilegedTenantRole(role?: string): boolean {
  return role === TENANT_ROLES.OWNER || role === TENANT_ROLES.ADMIN
}

function normalizeKindParam(kind: unknown): string | undefined {
  if (kind === undefined || kind === null) {
    return undefined
  }
  if (typeof kind !== 'string') {
    return undefined
  }
  const trimmed = kind.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

async function resolveAuthTokenConfig(
  pluginId: string,
  kind: string | undefined,
  response: HttpContext['response']
): Promise<{ kinds: PluginAuthTokenKind[]; kindConfig?: PluginAuthTokenKind } | null> {
  const manifest = await loadPluginManifest(pluginId)
  if (!manifest) {
    response.notFound({
      error: 'NotFound',
      message: `Plugin "${pluginId}" is not registered`,
    })
    return null
  }

  const kinds = manifest.authTokens?.kinds ?? []
  if (kinds.length === 0) {
    response.badRequest({
      error: 'ValidationError',
      message: `Plugin "${pluginId}" does not support auth tokens`,
    })
    return null
  }

  if (!kind) {
    return { kinds }
  }

  const kindConfig = kinds.find((entry) => entry.id === kind)
  if (!kindConfig) {
    response.badRequest({
      error: 'ValidationError',
      message: `Unknown token kind "${kind}"`,
    })
    return null
  }

  return { kinds, kindConfig }
}

function areScopesAllowed(scopes: string[], kind: PluginAuthTokenKind): boolean {
  const allowedScopes = new Set(kind.scopes.map((scope) => scope.id))
  return (
    scopes.every((scope) => allowedScopes.has(scope)) &&
    kind.scopes.every((scope) => !scope.required || scopes.includes(scope.id))
  )
}

type TokenAccess = {
  kind: string | undefined
  /** Restricts the tokens to the user's own, unless the user is a tenant owner or admin */
  userId: number | undefined
  actorUserId: number
}

/**
 * Checks shared by the list and revoke routes: token kind, plugin, membership and user.
 * Returns null once the error response is sent.
 */
async function resolveTokenAccess(
  { response, tenant, auth }: HttpContext,
  pluginId: string,
  kindParam: unknown
): Promise<TokenAccess | null> {
  const kind = normalizeKindParam(kindParam)
  if (kindParam !== undefined && !kind) {
    response.badRequest({
      error: 'ValidationError',
      message: 'kind query parameter must be a non-empty string',
    })
    return null
  }

  const config = await resolveAuthTokenConfig(pluginId, kind, response)
  if (!config) {
    return null
  }

  const tenantRole = tenant?.membership?.role
  if (!tenantRole) {
    response.forbidden({
      error: 'Forbidden',
      message: 'Tenant membership required',
    })
    return null
  }

  if (!auth.user) {
    response.unauthorized({
      error: 'Unauthorized',
      message: 'Authentication required',
    })
    return null
  }

  return {
    kind,
    userId: isPrivilegedTenantRole(tenantRole) ? undefined : auth.user.id,
    actorUserId: auth.user.id,
  }
}

/**
 * Core auth token management for user profile integrations.
 * Tenant-scoped via tenant middleware + RLS.
 */
export default class AuthTokensController {
  /**
   * GET /api/v1/auth-tokens?pluginId=example-app&kind=integration
   */
  async index(ctx: HttpContext): Promise<void> {
    const { request, response, tenant } = ctx
    const pluginId = request.input('pluginId')
    const kindParam = request.input('kind')

    if (typeof pluginId !== 'string' || pluginId.trim().length === 0) {
      return response.badRequest({
        error: 'ValidationError',
        message: 'pluginId query parameter is required',
      })
    }

    const access = await resolveTokenAccess(ctx, pluginId.trim(), kindParam)
    if (!access) {
      return
    }

    const tokens = await authTokenService.listTokens({
      tenantId: tenant!.id,
      pluginId: pluginId.trim(),
      ...access,
    })

    response.json({ data: tokens })
  }

  /**
   * POST /api/v1/auth-tokens
   */
  async store({ request, response, auth, tenant }: HttpContext): Promise<void> {
    const payload = await request.validateUsing(createAuthTokenValidator)

    if (!auth.user) {
      return response.unauthorized({
        error: 'Unauthorized',
        message: 'Authentication required',
      })
    }

    const tenantRole = tenant?.membership?.role
    if (!tenantRole) {
      return response.forbidden({
        error: 'Forbidden',
        message: 'Tenant membership required',
      })
    }

    const config = await resolveAuthTokenConfig(payload.pluginId, payload.kind, response)
    if (!config || !config.kindConfig) {
      return
    }
    if (isOAuthKind(config.kindConfig)) {
      return response.badRequest({
        error: 'ValidationError',
        message: `Tokens of kind "${payload.kind}" are only issued by OAuth sign-in`,
      })
    }

    const tenantModel = await Tenant.find(tenant!.id)
    if (!tenantModel) {
      return response.notFound({
        error: 'NotFound',
        message: 'Tenant not found',
      })
    }

    const quotaSnapshot = await tenantQuotaService.getSnapshot(tenantModel, auth.user.id)

    if (
      tenantQuotaService.willExceed(
        quotaSnapshot.authTokensPerTenant.limit,
        quotaSnapshot.authTokensPerTenant.used,
        1
      )
    ) {
      return response.badRequest({
        error: 'LimitReached',
        message: `Tenant auth token quota reached (${quotaSnapshot.authTokensPerTenant.limit}).`,
      })
    }

    if (
      tenantQuotaService.willExceed(
        quotaSnapshot.authTokensPerUser.limit,
        quotaSnapshot.authTokensPerUser.used,
        1
      )
    ) {
      return response.badRequest({
        error: 'LimitReached',
        message: `User auth token quota reached (${quotaSnapshot.authTokensPerUser.limit}).`,
      })
    }

    if (!areScopesAllowed(payload.scopes, config.kindConfig)) {
      return response.badRequest({
        error: 'ValidationError',
        message: 'A required scope is missing or a scope is not allowed for this token kind',
      })
    }

    try {
      const created = await authTokenService.createToken({
        tenantId: tenant!.id,
        userId: auth.user.id,
        actorUserId: auth.user.id,
        pluginId: payload.pluginId,
        kind: payload.kind,
        name: payload.name,
        scopes: payload.scopes,
        expiresAt: payload.expiresAt ?? null,
        requestIp: request.ip() ?? null,
        requestUserAgent: request.header('user-agent') ?? null,
      })

      response.created({ data: created })
    } catch (error) {
      if (error instanceof AuthTokenPolicyViolationError) {
        return response.forbidden({
          error: 'PolicyViolation',
          message: error.message,
          errors: [{ rule: error.rule, message: error.message }],
        })
      }

      const message = error instanceof Error ? error.message : 'Could not create token'
      if (message.toLowerCase().includes('expiration date')) {
        return response.badRequest({
          error: 'ValidationError',
          message,
        })
      }
      throw error
    }
  }

  /**
   * DELETE /api/v1/auth-tokens/:id?pluginId=example-app&kind=integration
   */
  async destroy(ctx: HttpContext): Promise<void> {
    const { request, params, response, tenant } = ctx
    const pluginId = request.input('pluginId')
    const kindParam = request.input('kind')
    const tokenId = params.id

    if (typeof pluginId !== 'string' || pluginId.trim().length === 0) {
      return response.badRequest({
        error: 'ValidationError',
        message: 'pluginId query parameter is required',
      })
    }

    if (typeof tokenId !== 'string' || tokenId.trim().length === 0) {
      return response.badRequest({
        error: 'ValidationError',
        message: 'Token id is required',
      })
    }

    const access = await resolveTokenAccess(ctx, pluginId.trim(), kindParam)
    if (!access) {
      return
    }

    const deleted = await authTokenService.revokeToken({
      tenantId: tenant!.id,
      pluginId: pluginId.trim(),
      tokenId: tokenId.trim(),
      ...access,
    })

    if (!deleted) {
      return response.notFound({
        error: 'NotFound',
        message: 'Token not found',
      })
    }

    response.json({
      data: { id: tokenId.trim() },
      message: 'Token revoked',
    })
  }
}

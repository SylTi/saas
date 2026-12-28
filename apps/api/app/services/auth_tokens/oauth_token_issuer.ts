import {
  PluginAuthTokenIssueError,
  pluginRegistry,
  type PluginAuthTokenDTO,
  type PluginAuthTokenKind,
  type PluginOAuthTokenIssueInput,
} from '@saas/plugins-core'
import AuthToken from '#models/auth_token'
import { pluginCapabilityService } from '#services/plugins/plugin_capability_service'
import { systemOps } from '#services/system_operation_service'
import { AuthTokenPolicyViolationError, authTokenService } from './auth_token_service.js'

export const ISSUE_CAPABILITY = 'core:auth-tokens:issue'

/** Raised by createToken() when the owner is not a member of the tenant */
const NOT_A_MEMBER = /must be an active tenant member$/

/**
 * Whether tokens of this kind can only be issued by an OAuth sign-in
 * (docs/plugin-development.md, "OAuth token kinds").
 */
export function isOAuthKind(kind: Pick<PluginAuthTokenKind, 'issuer'> | undefined): boolean {
  return kind?.issuer === 'oauth'
}

/**
 * The `issuer: "oauth"` kinds of active plugins, with the plugin that declares each.
 */
export function listOAuthKinds(): Array<{ pluginId: string; kind: PluginAuthTokenKind }> {
  return pluginRegistry
    .getActive()
    .flatMap(({ manifest }) =>
      (manifest.authTokens?.kinds ?? [])
        .filter(isOAuthKind)
        .map((kind) => ({ pluginId: manifest.pluginId, kind }))
    )
}

/**
 * Plugins other than the owner whose routes the kind lists. The issuer must be the only one.
 */
function foreignPlugins(ownerId: string, kind: PluginAuthTokenKind): Set<string> {
  const plugins = new Set<string>()
  for (const { pattern } of kind.routes ?? []) {
    const match = /^\/api\/v1\/apps\/([^/]+)\//.exec(pattern)
    if (match && match[1] !== ownerId) {
      plugins.add(match[1])
    }
  }
  return plugins
}

function findIssuableKind(issuerId: string, ownerId: string, kindId: string): PluginAuthTokenKind {
  const owner = pluginRegistry.get(ownerId)
  const kind =
    owner?.status === 'active'
      ? owner.manifest.authTokens?.kinds.find(({ id }) => id === kindId)
      : undefined
  if (!kind || !isOAuthKind(kind)) {
    throw new PluginAuthTokenIssueError(
      'E_TOKEN_KIND',
      `"${ownerId}" has no active kind "${kindId}" with issuer "oauth"`
    )
  }
  const foreign = [...foreignPlugins(ownerId, kind)]
  if (foreign.some((pluginId) => pluginId !== issuerId)) {
    throw new PluginAuthTokenIssueError(
      'E_TOKEN_KIND',
      `Kind "${kindId}" lists routes of ${foreign.join(', ')}: "${issuerId}" cannot issue it`
    )
  }
  return kind
}

function assertScopes(kind: PluginAuthTokenKind, scopes: string[]): void {
  const known = new Set(kind.scopes.map(({ id }) => id))
  const unknown = scopes.filter((scope) => !known.has(scope))
  const missing = kind.scopes.filter(({ id, required }) => required && !scopes.includes(id))
  if (unknown.length > 0 || missing.length > 0) {
    throw new PluginAuthTokenIssueError(
      'E_TOKEN_SCOPES',
      `Scopes refused for kind "${kind.id}": unknown [${unknown.join(', ')}], ` +
        `required missing [${missing.map(({ id }) => id).join(', ')}]`
    )
  }
}

/**
 * `authTokens.issue()` of a Tier C or main-app plugin: a token of an OAuth kind for a member of a tenant.
 */
export async function issueOAuthToken(
  issuerId: string,
  input: PluginOAuthTokenIssueInput
): Promise<{ token: PluginAuthTokenDTO; tokenValue: string }> {
  pluginCapabilityService.requireCapability(issuerId, ISSUE_CAPABILITY)
  const kind = findIssuableKind(issuerId, input.pluginId, input.kind)
  assertScopes(kind, input.scopes)

  try {
    return await authTokenService.createToken({
      tenantId: input.tenantId,
      userId: input.userId,
      actorUserId: input.userId,
      pluginId: input.pluginId,
      kind: kind.id,
      name: input.name,
      scopes: input.scopes,
      expiresAt: input.expiresAt,
      metadata: input.metadata,
    })
  } catch (error) {
    if (error instanceof AuthTokenPolicyViolationError) {
      throw new PluginAuthTokenIssueError('E_TOKEN_POLICY', error.message)
    }
    if (error instanceof Error && NOT_A_MEMBER.test(error.message)) {
      throw new PluginAuthTokenIssueError('E_TOKEN_OWNER', error.message)
    }
    throw error
  }
}

/**
 * `authTokens.revokeIssued()`: delete a token of an OAuth kind that the caller may issue.
 */
export async function revokeOAuthToken(
  issuerId: string,
  input: { tenantId: number; tokenId: string }
): Promise<boolean> {
  pluginCapabilityService.requireCapability(issuerId, ISSUE_CAPABILITY)
  const issuable = listOAuthKinds().filter(({ pluginId, kind }) =>
    [...foreignPlugins(pluginId, kind)].every((foreign) => foreign === issuerId)
  )
  if (issuable.length === 0) {
    return false
  }

  return systemOps.withoutSystemIdentity(input.tenantId, async (trx) => {
    const deleted = await trx
      .from(AuthToken.table)
      .where('tenant_id', input.tenantId)
      .where('id', input.tokenId)
      .where((query) => {
        for (const { pluginId, kind } of issuable) {
          query.orWhere((pair) => pair.where('plugin_id', pluginId).where('kind', kind.id))
        }
      })
      .delete()
    return Number(deleted) > 0
  })
}

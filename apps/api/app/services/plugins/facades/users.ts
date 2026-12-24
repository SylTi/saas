import type { HttpContext as AdonisHttpContext } from '@adonisjs/core/http'
import type { PluginHttpContext, UserDTO, UsersFacade } from '@saas/plugins-core'
import TenantMembership from '#models/tenant_membership'
import { assertFreshContext, readTenantContext } from './context.js'

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&')
}

export function createUsersFacade(pluginId: string, boundContext: PluginHttpContext): UsersFacade {
  const toUserDto = (row: {
    id: number
    fullName: string | null
    email: string
    avatarUrl: string | null
  }): UserDTO => ({
    id: row.id,
    fullName: row.fullName ?? '',
    email: row.email,
    avatarUrl: row.avatarUrl,
  })

  return {
    async findById(userId: number) {
      const tenantContext = readTenantContext(pluginId, boundContext)
      if (!tenantContext) {
        return null
      }

      const membership = await TenantMembership.query({
        client: tenantContext.tenantDb as AdonisHttpContext['tenantDb'],
      })
        .where('tenant_id', tenantContext.tenantId)
        .where('user_id', userId)
        .preload('user')
        .first()

      if (!membership?.user) {
        return null
      }

      return toUserDto(membership.user)
    },

    async findByIds(userIds: number[]) {
      const tenantContext = readTenantContext(pluginId, boundContext)
      if (!tenantContext || userIds.length === 0) {
        return []
      }

      const memberships = await TenantMembership.query({
        client: tenantContext.tenantDb as AdonisHttpContext['tenantDb'],
      })
        .where('tenant_id', tenantContext.tenantId)
        .whereIn('user_id', userIds)
        .preload('user')

      return memberships
        .filter((membership) => membership.user)
        .map((membership) => toUserDto(membership.user))
    },

    async search(query: string, limit?: number) {
      const tenantContext = readTenantContext(pluginId, boundContext)
      if (!tenantContext) {
        return []
      }

      const trimmed = query.trim()
      if (trimmed.length < 2) {
        return []
      }

      const effectiveLimit = Math.min(Math.max(limit ?? 20, 1), 50)
      const pattern = `%${escapeLikePattern(trimmed)}%`
      const memberships = await TenantMembership.query({
        client: tenantContext.tenantDb as AdonisHttpContext['tenantDb'],
      })
        .where('tenant_id', tenantContext.tenantId)
        .whereHas('user', (userQuery) => {
          userQuery.where((builder) => {
            builder.whereILike('full_name', pattern).orWhereILike('email', pattern)
          })
        })
        .preload('user')
        .orderBy('user_id')
        .limit(effectiveLimit)

      return memberships
        .filter((membership) => membership.user)
        .map((membership) => toUserDto(membership.user))
    },

    async currentUser() {
      assertFreshContext(pluginId, boundContext)
      const currentUserId = boundContext.auth?.user?.id
      if (!currentUserId) {
        return null
      }
      return this.findById(currentUserId)
    },
  }
}

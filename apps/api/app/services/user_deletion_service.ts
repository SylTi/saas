import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import Subscription from '#models/subscription'
import Tenant from '#models/tenant'
import TenantMembership from '#models/tenant_membership'
import User from '#models/user'
import { systemOps } from '#services/system_operation_service'
import { isForeignKeyViolation } from '#utils/database_errors'

export interface DeletedTenant {
  id: number
  name: string
}

/**
 * Thrown when a user cannot be deleted yet. Nothing has been changed.
 */
export class UserDeletionBlockedError extends Error {
  readonly code = 'USER_DELETION_BLOCKED' as const

  constructor(message: string) {
    super(message)
    this.name = 'UserDeletionBlockedError'
  }
}

function describeTenants(tenants: Tenant[]): string {
  return tenants.map((tenant) => `${tenant.name} (#${tenant.id})`).join(', ')
}

export class UserDeletionService {
  /**
   * Delete a user together with their personal tenants, in one transaction.
   *
   * Refused while the user owns a tenant that others depend on or that a payment provider
   * still bills. Tenants the user is only a member of are kept.
   *
   * SECURITY: runs in the system RLS context. The caller must have authorized the deletion.
   *
   * @returns the personal tenants that were deleted with the user
   * @throws {UserDeletionBlockedError} when something still depends on the user
   */
  async deleteUser(userId: number): Promise<DeletedTenant[]> {
    try {
      return await systemOps.withSystemContext(async (trx) => {
        const user = await User.query({ client: trx }).where('id', userId).forUpdate().firstOrFail()
        const ownedTenants = await Tenant.query({ client: trx })
          .where('ownerId', userId)
          .orderBy('id')
          .forUpdate()

        await this.assertTenantsCanBeDeleted(ownedTenants, userId, trx)

        for (const tenant of ownedTenants) {
          await tenant.delete()
        }
        await user.delete()

        return ownedTenants.map(({ id, name }) => ({ id, name }))
      })
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw new UserDeletionBlockedError(
          'Other records still depend on this user. Remove or reassign them first.'
        )
      }
      throw error
    }
  }

  private async assertTenantsCanBeDeleted(
    tenants: Tenant[],
    userId: number,
    trx: TransactionClientContract
  ): Promise<void> {
    const teams = tenants.filter((tenant) => !tenant.isPersonal())
    if (teams.length > 0) {
      throw new UserDeletionBlockedError(
        `This user owns workspaces that must be deleted first: ${describeTenants(teams)}`
      )
    }

    for (const tenant of tenants) {
      const otherMember = await TenantMembership.query({ client: trx })
        .where('tenantId', tenant.id)
        .whereNot('userId', userId)
        .first()
      if (otherMember) {
        throw new UserDeletionBlockedError(
          `The personal workspace of this user has other members: ${describeTenants([tenant])}`
        )
      }

      // Cancelling at the provider cannot be rolled back, so it is left to an explicit action
      const subscriptions = await Subscription.getBilledByProvider(tenant.id, trx)
      if (subscriptions.length > 0) {
        throw new UserDeletionBlockedError(
          `The personal workspace of this user has a paid subscription that must be cancelled at the payment provider first: ${describeTenants([tenant])}`
        )
      }
    }
  }
}

export const userDeletionService = new UserDeletionService()

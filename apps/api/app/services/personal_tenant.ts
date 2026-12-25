import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import Tenant from '#models/tenant'
import TenantMembership from '#models/tenant_membership'
import type User from '#models/user'
import { TENANT_ROLES } from '#constants/roles'

/**
 * Create the personal tenant every account starts with (the tenant is the billing unit),
 * with the user as its owner, and make it their current tenant.
 *
 * @param trx - Transaction with system RLS context: tenants and tenant_memberships have RLS
 */
export async function createPersonalTenant(
  user: User,
  name: string,
  trx: TransactionClientContract
): Promise<Tenant> {
  const tenant = await Tenant.createWithMainApp(
    {
      name,
      slug: `personal-${user.id}-${Date.now()}`,
      type: 'personal',
      ownerId: user.id,
      balance: 0,
      balanceCurrency: 'usd',
    },
    trx
  )

  await TenantMembership.create(
    {
      userId: user.id,
      tenantId: tenant.id,
      role: TENANT_ROLES.OWNER,
    },
    { client: trx }
  )

  user.currentTenantId = tenant.id
  await user.useTransaction(trx).save()

  return tenant
}

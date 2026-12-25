import { DateTime } from 'luxon'
import { column, belongsTo } from '@adonisjs/lucid/orm'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import BaseModel from '#models/base_model'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import Tenant from '#models/tenant'

export default class PaymentCustomer extends BaseModel {
  static table = 'payment_customers'

  @column({ isPrimary: true })
  declare id: number

  // Tenant is the billing unit - each tenant has one payment customer per provider
  @column()
  declare tenantId: number

  @column()
  declare provider: string

  @column()
  declare providerCustomerId: string

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  @belongsTo(() => Tenant)
  declare tenant: BelongsTo<typeof Tenant>

  /**
   * Find payment customer by tenant and provider
   */
  static async findByTenant(tenantId: number, provider: string): Promise<PaymentCustomer | null> {
    return PaymentCustomer.query().where('tenantId', tenantId).where('provider', provider).first()
  }

  /**
   * Find the payment customer of a tenant that must already have one
   */
  static async requireByTenant(tenantId: number, provider: string): Promise<PaymentCustomer> {
    const customer = await PaymentCustomer.findByTenant(tenantId, provider)
    if (!customer) {
      throw new Error('No payment customer found for this tenant')
    }
    return customer
  }

  /**
   * Record the provider customer of a tenant, replacing the one it had. When another transaction
   * records the customer of the same tenant and provider, this waits until that one ends.
   *
   * @param trx - Transaction client with RLS context set
   */
  static async upsertByTenant(
    tenantId: number,
    provider: string,
    providerCustomerId: string,
    trx: TransactionClientContract
  ): Promise<void> {
    const now = DateTime.now().toJSDate()
    await trx
      .insertQuery()
      .table(this.table)
      .insert({
        tenant_id: tenantId,
        provider,
        provider_customer_id: providerCustomerId,
        created_at: now,
        updated_at: now,
      })
      .onConflict(['tenant_id', 'provider'])
      .merge(['provider_customer_id', 'updated_at'])
  }
}

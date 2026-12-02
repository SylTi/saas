import type { HttpContext } from '@adonisjs/core/http'
import { pluginRegistry, type PluginPurchasableDefinition } from '@saas/plugins-core'
import type { PurchasablePriceDTO } from '@saas/shared'
import PluginPurchasablePrice from '#models/plugin_purchasable_price'
import {
  createPurchasablePriceValidator,
  listPurchasablePricesValidator,
  updatePurchasablePriceValidator,
} from '#validators/admin'

function findDeclaredPurchasable(
  pluginId: string,
  sku: string
): PluginPurchasableDefinition | null {
  const purchasables = pluginRegistry.get(pluginId)?.manifest.purchasables ?? []
  return purchasables.find((item) => item.sku === sku) ?? null
}

function toDTO(price: PluginPurchasablePrice): PurchasablePriceDTO {
  return {
    id: price.id,
    pluginId: price.pluginId,
    sku: price.sku,
    displayName: findDeclaredPurchasable(price.pluginId, price.sku)?.displayName ?? null,
    provider: price.provider,
    providerPriceId: price.providerPriceId,
    currency: price.currency,
    unitAmount: price.unitAmount,
    isActive: price.isActive,
    createdAt: price.createdAt.toISO() ?? '',
    updatedAt: price.updatedAt?.toISO() ?? null,
  }
}

async function hasConflict(input: {
  pluginId: string
  sku: string
  provider: string
  providerPriceId: string
  excludeId?: number
}): Promise<boolean> {
  const query = PluginPurchasablePrice.query().where((builder) => {
    builder
      .where((sameSku) =>
        sameSku
          .where('pluginId', input.pluginId)
          .where('sku', input.sku)
          .where('provider', input.provider)
      )
      .orWhere((sameProviderPrice) =>
        sameProviderPrice
          .where('provider', input.provider)
          .where('providerPriceId', input.providerPriceId)
      )
  })
  if (input.excludeId !== undefined) {
    query.whereNot('id', input.excludeId)
  }
  return (await query.first()) !== null
}

/**
 * Admin management of plugin purchasable prices (one-off purchases).
 * Each declared plugin SKU maps to at most one price per payment provider.
 */
export default class AdminPurchasablePricesController {
  /**
   * GET /api/v1/admin/purchasable-prices
   */
  async index({ request, response }: HttpContext): Promise<void> {
    const { pluginId } = await request.validateUsing(listPurchasablePricesValidator)
    const query = PluginPurchasablePrice.query()
    if (pluginId) {
      query.where('pluginId', pluginId)
    }
    const prices = await query.orderBy('pluginId', 'asc').orderBy('sku', 'asc')
    response.json({ data: prices.map(toDTO) })
  }

  /**
   * POST /api/v1/admin/purchasable-prices
   */
  async store({ request, response }: HttpContext): Promise<void> {
    const data = await request.validateUsing(createPurchasablePriceValidator)

    if (!findDeclaredPurchasable(data.pluginId, data.sku)) {
      return response.badRequest({
        error: 'UnknownPurchasable',
        message: `Plugin "${data.pluginId}" does not declare purchasable "${data.sku}"`,
      })
    }

    if (await hasConflict(data)) {
      return response.conflict({
        error: 'ConflictError',
        message: 'A price already exists for this SKU and provider, or for this provider price ID',
      })
    }

    const price = await PluginPurchasablePrice.create({
      pluginId: data.pluginId,
      sku: data.sku,
      provider: data.provider,
      providerPriceId: data.providerPriceId,
      currency: data.currency.toLowerCase(),
      unitAmount: data.unitAmount,
      isActive: data.isActive ?? true,
    })

    response.created({ data: toDTO(price), message: 'Purchasable price created successfully' })
  }

  /**
   * PUT /api/v1/admin/purchasable-prices/:id
   */
  async update({ params, request, response }: HttpContext): Promise<void> {
    const price = await PluginPurchasablePrice.findOrFail(params.id)
    const data = await request.validateUsing(updatePurchasablePriceValidator)

    if (
      data.providerPriceId !== undefined &&
      (await hasConflict({
        pluginId: price.pluginId,
        sku: price.sku,
        provider: price.provider,
        providerPriceId: data.providerPriceId,
        excludeId: price.id,
      }))
    ) {
      return response.conflict({
        error: 'ConflictError',
        message: 'A price with this provider price ID already exists',
      })
    }

    if (data.providerPriceId !== undefined) price.providerPriceId = data.providerPriceId
    if (data.unitAmount !== undefined) price.unitAmount = data.unitAmount
    if (data.isActive !== undefined) price.isActive = data.isActive
    await price.save()
    response.json({ data: toDTO(price), message: 'Purchasable price updated successfully' })
  }

  /**
   * DELETE /api/v1/admin/purchasable-prices/:id
   * Past purchases keep their SKU; their price reference is cleared.
   */
  async destroy({ params, response }: HttpContext): Promise<void> {
    const price = await PluginPurchasablePrice.findOrFail(params.id)
    await price.delete()
    response.json({ message: 'Purchasable price deleted successfully' })
  }
}

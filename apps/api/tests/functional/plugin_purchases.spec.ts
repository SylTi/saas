import { test } from '@japa/runner'
import request from 'supertest'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import {
  pluginRegistry,
  type PluginBillingService,
  type PluginHttpContext,
  type PluginManifest,
  type PluginPurchaseCompletedHandler,
  type PluginPurchaseDTO,
} from '@saas/plugins-core'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import PluginPurchasablePrice from '#models/plugin_purchasable_price'
import { purchaseHandlerRegistry } from '#services/plugin_purchases/purchase_handler_registry'
import { createPluginBillingService } from '#services/plugins/plugin_billing_service'
import { truncateAllTables } from '../bootstrap.js'
import {
  BASE_URL,
  adminDb,
  checkoutSessionEvent,
  createStripePurchasePrice,
  createTenant,
  createUser,
  loginAndGetCookie,
  postStripeWebhook,
  purchaseRows,
  uniqueId,
} from './helpers/plugin_purchase_fixtures.js'

const PLUGIN_ID = 'purchase-test'
const STRIPE_PRICE_ID = 'price_test_credits_500'

const MANIFEST: PluginManifest = {
  pluginId: PLUGIN_ID,
  packageName: '@plugins/purchase-test',
  version: '1.0.0',
  tier: 'B',
  requestedCapabilities: [
    { capability: 'app:billing:read', reason: 'Plan limits' },
    { capability: 'app:billing:purchase', reason: 'Credit packs' },
  ],
  purchasables: [{ sku: 'credits-500', displayName: '500 credits' }],
}

function createStripePrice(): Promise<PluginPurchasablePrice> {
  return createStripePurchasePrice({
    pluginId: PLUGIN_ID,
    sku: 'credits-500',
    providerPriceId: STRIPE_PRICE_ID,
    unitAmount: 1999,
  })
}

test.group('Plugin purchases - Stripe webhook fulfilment', (group) => {
  let unregisterHandler: () => void = () => {}

  group.each.setup(async () => {
    await truncateAllTables()
  })

  group.each.teardown(() => {
    unregisterHandler()
  })

  function registerHandler(handler: PluginPurchaseCompletedHandler): void {
    unregisterHandler = purchaseHandlerRegistry.register(PLUGIN_ID, handler)
  }

  test('records a paid purchase once and runs the handler under tenant RLS', async ({ assert }) => {
    const { tenant, owner } = await createTenant()
    const price = await createStripePrice()
    const received: Array<{ purchase: PluginPurchaseDTO; rlsTenantId: string }> = []
    registerHandler(async (purchase, { tenantDb }) => {
      const trx = tenantDb as { rawQuery: typeof db.rawQuery }
      const result = await trx.rawQuery("SELECT current_setting('app.tenant_id', true) AS tenant")
      received.push({ purchase, rlsTenantId: result.rows[0].tenant })
    })

    const sessionId = `cs_test_${uniqueId()}`
    const event = {
      sessionId,
      tenantId: tenant.id,
      priceId: price.id,
      buyerId: owner.id,
      paymentStatus: 'paid' as const,
    }
    const completed = checkoutSessionEvent({
      ...event,
      eventId: `evt_${uniqueId()}`,
      type: 'checkout.session.completed',
    })

    const first = await postStripeWebhook(completed)
    assert.equal(first.status, 200)
    assert.isTrue(first.body.data.processed)

    const redelivery = await postStripeWebhook(completed)
    assert.equal(redelivery.status, 200)
    assert.isFalse(redelivery.body.data.processed)

    const sibling = await postStripeWebhook(
      checkoutSessionEvent({
        ...event,
        eventId: `evt_${uniqueId()}`,
        type: 'checkout.session.async_payment_succeeded',
      })
    )
    assert.equal(sibling.status, 200)

    assert.lengthOf(received, 1)
    assert.equal(received[0].rlsTenantId, String(tenant.id))
    assert.include(received[0].purchase, {
      tenantId: tenant.id,
      pluginId: PLUGIN_ID,
      sku: 'credits-500',
      provider: 'stripe',
      providerPaymentId: sessionId,
      amount: 1999,
      currency: 'usd',
      purchasedByUserId: owner.id,
    })

    const rows = await purchaseRows()
    assert.lengthOf(rows, 1)
    assert.equal(rows[0].tenant_id, tenant.id)
    assert.equal(rows[0].purchasable_price_id, price.id)
  })

  test('rolls everything back when the handler fails, then fulfils on retry', async ({
    assert,
  }) => {
    const { tenant, owner } = await createTenant()
    const price = await createStripePrice()
    const payload = checkoutSessionEvent({
      eventId: `evt_${uniqueId()}`,
      type: 'checkout.session.completed',
      sessionId: `cs_test_${uniqueId()}`,
      tenantId: tenant.id,
      priceId: price.id,
      buyerId: owner.id,
      paymentStatus: 'paid',
    })

    registerHandler(async () => {
      throw new Error('credits table unavailable')
    })
    const failed = await postStripeWebhook(payload)
    assert.equal(failed.status, 400)
    assert.lengthOf(await purchaseRows(), 0)
    const processed = await adminDb().from('processed_webhook_events').where('provider', 'stripe')
    assert.lengthOf(processed, 0, 'event must stay unprocessed so Stripe retries it')

    unregisterHandler()
    let fulfilled = 0
    registerHandler(async () => {
      fulfilled++
    })
    const retried = await postStripeWebhook(payload)
    assert.equal(retried.status, 200)
    assert.equal(fulfilled, 1)
    assert.lengthOf(await purchaseRows(), 1)
  })

  test('waits for async payment success before fulfilling', async ({ assert }) => {
    const { tenant, owner } = await createTenant()
    const price = await createStripePrice()
    let fulfilled = 0
    registerHandler(async () => {
      fulfilled++
    })
    const event = {
      sessionId: `cs_test_${uniqueId()}`,
      tenantId: tenant.id,
      priceId: price.id,
      buyerId: owner.id,
    }

    await postStripeWebhook(
      checkoutSessionEvent({
        ...event,
        eventId: `evt_${uniqueId()}`,
        type: 'checkout.session.completed',
        paymentStatus: 'unpaid',
      })
    )
    assert.equal(fulfilled, 0)
    assert.lengthOf(await purchaseRows(), 0)

    await postStripeWebhook(
      checkoutSessionEvent({
        ...event,
        eventId: `evt_${uniqueId()}`,
        type: 'checkout.session.async_payment_succeeded',
        paymentStatus: 'paid',
      })
    )
    assert.equal(fulfilled, 1)
    assert.lengthOf(await purchaseRows(), 1)
  })

  test('rejects a purchase without a registered handler and records nothing', async ({
    assert,
  }) => {
    const { tenant, owner } = await createTenant()
    const price = await createStripePrice()

    const response = await postStripeWebhook(
      checkoutSessionEvent({
        eventId: `evt_${uniqueId()}`,
        type: 'checkout.session.completed',
        sessionId: `cs_test_${uniqueId()}`,
        tenantId: tenant.id,
        priceId: price.id,
        buyerId: owner.id,
        paymentStatus: 'paid',
      })
    )

    assert.equal(response.status, 400)
    assert.lengthOf(await purchaseRows(), 0)
  })
})

test.group('Plugin billing - tenant subscription', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
    pluginRegistry.register(MANIFEST)
    pluginRegistry.grantCapabilities(PLUGIN_ID, ['app:billing:read', 'app:billing:purchase'])
  })

  group.each.teardown(() => {
    pluginRegistry.unregister(PLUGIN_ID)
  })

  function billingFor(tenantId: number): {
    ctx: PluginHttpContext
    billing: PluginBillingService
  } {
    const ctx: PluginHttpContext = { tenant: { id: tenantId } }
    return {
      ctx,
      billing: createPluginBillingService({
        pluginId: PLUGIN_ID,
        manifest: MANIFEST,
        deps: {
          getRequestScope: (candidate) =>
            candidate === ctx
              ? {
                  tenantId,
                  actorUserId: 0,
                  actorRole: 'owner',
                  requestIp: null,
                  requestUserAgent: null,
                }
              : null,
          getTenantId: (candidate) => (candidate === ctx ? tenantId : null),
        },
      }),
    }
  }

  test('returns the active subscription tier', async ({ assert }) => {
    const { tenant } = await createTenant()
    const tier = await SubscriptionTier.findByOrFail('slug', 'tier2')
    const expiresAt = DateTime.now().plus({ days: 30 })
    await Subscription.create({
      tenantId: tenant.id,
      tierId: tier.id,
      status: 'active',
      startsAt: DateTime.now(),
      expiresAt,
    })
    const { ctx, billing } = billingFor(tenant.id)

    const subscription = await billing.getSubscription(ctx)

    assert.equal(subscription.source, 'subscription')
    assert.equal(subscription.tier.slug, 'tier2')
    assert.equal(subscription.tier.level, 2)
    assert.isFalse(subscription.tier.isFree)
    assert.isNotNull(subscription.expiresAt)
  })

  test('falls back to the free tier without an unexpired subscription', async ({ assert }) => {
    const { tenant } = await createTenant()
    const tier = await SubscriptionTier.findByOrFail('slug', 'tier2')
    await Subscription.create({
      tenantId: tenant.id,
      tierId: tier.id,
      status: 'active',
      startsAt: DateTime.now().minus({ days: 60 }),
      expiresAt: DateTime.now().minus({ days: 1 }),
    })
    const { ctx, billing } = billingFor(tenant.id)

    const subscription = await billing.getSubscription(ctx)

    assert.equal(subscription.source, 'default')
    assert.equal(subscription.tier.slug, 'free')
    assert.isTrue(subscription.tier.isFree)
    assert.isNull(subscription.expiresAt)
  })

  test('lists active offers for declared SKUs', async ({ assert }) => {
    const { tenant } = await createTenant()
    await createStripePrice()
    await PluginPurchasablePrice.create({
      pluginId: PLUGIN_ID,
      sku: 'credits-500',
      provider: 'paddle',
      providerPriceId: 'pri_other_provider',
      currency: 'usd',
      unitAmount: 1,
      isActive: true,
    })
    const { ctx, billing } = billingFor(tenant.id)

    const offers = await billing.listPurchasables(ctx)

    assert.deepEqual(offers, [
      {
        sku: 'credits-500',
        displayName: '500 credits',
        description: null,
        currency: 'usd',
        unitAmount: 1999,
      },
    ])
  })
})

test.group('Admin purchasable prices API', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
    pluginRegistry.register(MANIFEST)
  })

  group.each.teardown(() => {
    pluginRegistry.unregister(PLUGIN_ID)
  })

  test('admin maps a declared SKU to a provider price and manages it', async ({ assert }) => {
    const admin = await createUser('admin')
    const cookies = await loginAndGetCookie(admin.email)
    const body = {
      pluginId: PLUGIN_ID,
      sku: 'credits-500',
      provider: 'stripe',
      providerPriceId: STRIPE_PRICE_ID,
      currency: 'USD',
      unitAmount: 1999,
    }

    const created = await request(BASE_URL)
      .post('/api/v1/admin/purchasable-prices')
      .set('Cookie', cookies)
      .send(body)
      .expect(201)
    assert.include(created.body.data, {
      pluginId: PLUGIN_ID,
      sku: 'credits-500',
      displayName: '500 credits',
      currency: 'usd',
      isActive: true,
    })
    const id = created.body.data.id

    await request(BASE_URL)
      .post('/api/v1/admin/purchasable-prices')
      .set('Cookie', cookies)
      .send(body)
      .expect(409)

    const unknown = await request(BASE_URL)
      .post('/api/v1/admin/purchasable-prices')
      .set('Cookie', cookies)
      .send({ ...body, sku: 'credits-999', providerPriceId: 'price_x' })
      .expect(400)
    assert.equal(unknown.body.error, 'UnknownPurchasable')

    const listed = await request(BASE_URL)
      .get('/api/v1/admin/purchasable-prices')
      .query({ pluginId: PLUGIN_ID })
      .set('Cookie', cookies)
      .expect(200)
    assert.lengthOf(listed.body.data, 1)

    const updated = await request(BASE_URL)
      .put(`/api/v1/admin/purchasable-prices/${id}`)
      .set('Cookie', cookies)
      .send({ unitAmount: 2499, isActive: false })
      .expect(200)
    assert.equal(updated.body.data.unitAmount, 2499)
    assert.isFalse(updated.body.data.isActive)

    await request(BASE_URL)
      .delete(`/api/v1/admin/purchasable-prices/${id}`)
      .set('Cookie', cookies)
      .expect(200)
    assert.lengthOf(await adminDb().from('plugin_purchasable_prices'), 0)
  })

  test('non-admin users cannot manage purchasable prices', async () => {
    const user = await createUser('user')
    const cookies = await loginAndGetCookie(user.email)

    await request(BASE_URL)
      .get('/api/v1/admin/purchasable-prices')
      .set('Cookie', cookies)
      .expect(403)
  })
})

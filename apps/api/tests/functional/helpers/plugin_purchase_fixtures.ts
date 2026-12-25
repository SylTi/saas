import request from 'supertest'
import Stripe from 'stripe'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import Tenant from '#models/tenant'
import TenantMembership from '#models/tenant_membership'
import PluginPurchasablePrice from '#models/plugin_purchasable_price'

/**
 * Shared fixtures for plugin purchase / refund functional tests
 * (real test DB, signed Stripe webhooks through the HTTP server).
 */

export const BASE_URL = `http://${process.env.HOST}:${process.env.PORT}`

export function uniqueId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 8)
}

export function adminDb(): ReturnType<typeof db.connection> {
  return db.connection('postgres_admin')
}

export async function createUser(role: 'admin' | 'user' = 'user'): Promise<User> {
  return User.create({
    email: `${role}-${uniqueId()}@example.com`,
    password: 'password123',
    role,
    emailVerified: true,
    mfaEnabled: false,
  })
}

export async function createTenant(): Promise<{ tenant: Tenant; owner: User }> {
  const owner = await createUser()
  const tenant = await Tenant.create({
    name: `Tenant ${uniqueId()}`,
    slug: `tenant-${uniqueId()}`,
    ownerId: owner.id,
    type: 'team',
  })
  await TenantMembership.create({ userId: owner.id, tenantId: tenant.id, role: 'owner' })
  return { tenant, owner }
}

export async function loginAndGetCookie(email: string): Promise<string[]> {
  const response = await request(BASE_URL)
    .post('/api/v1/auth/login')
    .send({ email, password: 'password123' })
    .set('Accept', 'application/json')
  if (response.status !== 200) {
    throw new Error(`Login failed: ${response.status}`)
  }
  const cookies = response.headers['set-cookie']
  return Array.isArray(cookies) ? cookies : []
}

export async function createStripePurchasePrice(input: {
  pluginId: string
  sku: string
  providerPriceId: string
  unitAmount: number
}): Promise<PluginPurchasablePrice> {
  return PluginPurchasablePrice.create({
    pluginId: input.pluginId,
    sku: input.sku,
    provider: 'stripe',
    providerPriceId: input.providerPriceId,
    currency: 'usd',
    unitAmount: input.unitAmount,
    isActive: true,
  })
}

export function checkoutSessionEvent(input: {
  eventId: string
  type: 'checkout.session.completed' | 'checkout.session.async_payment_succeeded'
  sessionId: string
  tenantId: number
  priceId: number
  buyerId: number
  paymentStatus: 'paid' | 'unpaid'
  amountTotal?: number
  paymentIntentId?: string
}): string {
  return JSON.stringify({
    id: input.eventId,
    object: 'event',
    type: input.type,
    data: {
      object: {
        id: input.sessionId,
        object: 'checkout.session',
        mode: 'payment',
        payment_status: input.paymentStatus,
        payment_intent: input.paymentIntentId ?? null,
        amount_total: input.amountTotal ?? 1999,
        currency: 'usd',
        client_reference_id: `tenant_${input.tenantId}`,
        metadata: {
          tenant_id: String(input.tenantId),
          purchase_price_id: String(input.priceId),
          purchased_by: String(input.buyerId),
        },
      },
    },
  })
}

export function chargeRefundedEvent(input: {
  eventId: string
  chargeId: string
  paymentIntentId: string
  amount: number
  amountRefunded: number
}): string {
  return JSON.stringify({
    id: input.eventId,
    object: 'event',
    type: 'charge.refunded',
    data: {
      object: {
        id: input.chargeId,
        object: 'charge',
        payment_intent: input.paymentIntentId,
        amount: input.amount,
        amount_refunded: input.amountRefunded,
        refunded: input.amountRefunded >= input.amount,
        currency: 'usd',
        metadata: {},
      },
    },
  })
}

export function postStripeWebhook(payload: string, signedPayload = payload): request.Test {
  const stripe = new Stripe('sk_test_placeholder_for_tests')
  const signature = stripe.webhooks.generateTestHeaderString({
    payload: signedPayload,
    secret: process.env.STRIPE_WEBHOOK_SECRET ?? '',
  })
  return request(BASE_URL)
    .post('/api/v1/webhooks/stripe')
    .set('Content-Type', 'application/json')
    .set('stripe-signature', signature)
    .send(payload)
}

export async function purchaseRows(): Promise<Array<Record<string, unknown>>> {
  return adminDb().from('plugin_purchases').orderBy('id', 'asc')
}

export async function refundRows(): Promise<Array<Record<string, unknown>>> {
  return adminDb().from('plugin_purchase_refunds').orderBy('id', 'asc')
}

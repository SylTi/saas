import { test } from '@japa/runner'
import sinon from 'sinon'
import PaymentCustomer from '#models/payment_customer'
import Price from '#models/price'
import { createPaymentProvider } from '#services/providers/payment_provider_factory'
import type { PaymentProviderName } from '@saas/shared'
import { useProviderEnv } from '../../functional/helpers/subscription_webhook_fixtures.js'

const PROVIDERS: PaymentProviderName[] = ['stripe', 'paddle', 'lemonsqueezy', 'polar']
const TENANT = { tenantId: 7, email: 'owner@example.test' }

test.group('Local records of a checkout or portal session', (group) => {
  let restoreEnv: () => void = () => {}

  group.each.setup(() => {
    restoreEnv = useProviderEnv()
  })
  group.each.teardown(() => {
    sinon.restore()
    restoreEnv()
  })

  test('{$self}: a checkout only takes a price of this provider, with its tier')
    .with(PROVIDERS)
    .run(async ({ assert }, name) => {
      const steps: unknown[][] = []
      interface PriceQuery {
        where(...args: unknown[]): PriceQuery
        preload(relation: string, nested?: (inner: PriceQuery) => void): PriceQuery
        firstOrFail(): Promise<Price>
      }
      const query: PriceQuery = {
        where: (...args) => {
          steps.push(args)
          return query
        },
        preload: (relation, nested) => {
          steps.push(['preload', relation])
          nested?.(query)
          return query
        },
        firstOrFail: async () => {
          throw new Error('Row not found')
        },
      }
      sinon.stub(Price, 'query').returns(query as unknown as ReturnType<typeof Price.query>)
      const customer = sinon.stub(PaymentCustomer, 'findByTenant').resolves(null)
      const provider = await createPaymentProvider(name)

      await assert.rejects(
        () =>
          provider.createCheckoutSession({
            tenant: TENANT,
            priceId: 3,
            successUrl: 'https://app.example.test/success',
            cancelUrl: 'https://app.example.test/cancel',
          }),
        'Row not found'
      )
      assert.deepEqual(steps, [
        ['id', 3],
        ['provider', name],
        ['preload', 'product'],
        ['preload', 'tier'],
      ])
      assert.isTrue(customer.notCalled)
    })

  test('{$self}: the portal needs a payment customer of this provider')
    .with(PROVIDERS)
    .run(async ({ assert }, name) => {
      const find = sinon.stub(PaymentCustomer, 'findByTenant').resolves(null)
      const provider = await createPaymentProvider(name)
      const open = (): Promise<unknown> =>
        provider.createCustomerPortalSession({
          tenant: TENANT,
          returnUrl: 'https://app.example.test/billing',
        })

      await assert.rejects(open, 'No payment customer found for this tenant')
      find.resolves(new PaymentCustomer())
      assert.deepEqual(await open(), { url: 'https://app.example.test/billing' })
      assert.deepEqual(find.args, [
        [7, name],
        [7, name],
      ])
    })
})

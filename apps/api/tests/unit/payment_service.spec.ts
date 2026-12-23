import { test } from '@japa/runner'
import sinon from 'sinon'
import PaymentService from '#services/payment_service'
import type Subscription from '#models/subscription'
import type { PaymentProvider } from '#services/types/payment_provider'

const SUBSCRIPTION = {
  providerName: 'stripe',
  providerSubscriptionId: 'sub_1',
} as unknown as Subscription

function createService(isSubscriptionCancelled: sinon.SinonStub): PaymentService {
  return new PaymentService({
    name: 'stripe',
    cancelSubscription: sinon.stub().rejects(new Error('provider refused')),
    isSubscriptionCancelled,
  } as unknown as PaymentProvider)
}

test.group('PaymentService - cancelSubscription', () => {
  test('succeeds when the subscription is already cancelled at the provider', async ({
    assert,
  }) => {
    const lookup = sinon.stub().resolves(true)

    await createService(lookup).cancelSubscription(SUBSCRIPTION)

    assert.isTrue(lookup.calledOnceWithExactly('sub_1'))
  })

  test('reports the provider error when the subscription is still running', async ({ assert }) => {
    for (const lookup of [
      sinon.stub().resolves(false),
      sinon.stub().rejects(new Error('lookup failed')),
    ]) {
      await assert.rejects(
        () => createService(lookup).cancelSubscription(SUBSCRIPTION),
        'provider refused'
      )
    }
  })
})

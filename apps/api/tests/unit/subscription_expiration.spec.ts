import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { DateTime } from 'luxon'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import Tenant from '#models/tenant'
import sinon from 'sinon'
import MailService from '#services/mail_service'
import SubscriptionService from '#services/subscription_service'

const subscription = {
  tenantId: 7,
  tenantName: 'Test workspace',
  ownerEmail: 'owner@example.test',
  previousTierName: 'Professional',
  expiresAt: '2026-01-01T00:00:00.000Z',
}

test.group('Subscription expiration notification', (group) => {
  group.each.teardown(() => sinon.restore())

  test('locks eligible subscriptions in the expiration transaction', async ({ assert }) => {
    const trx = { rawQuery: sinon.stub().resolves() } as unknown as TransactionClientContract
    const transaction = sinon
      .stub(db, 'transaction')
      .callsFake((async (callback: (client: TransactionClientContract) => Promise<void>) =>
        callback(trx)) as typeof db.transaction)

    const defaultTier = new SubscriptionTier()
    defaultTier.id = 1
    const tierQuery = {
      where: sinon.stub().returnsThis(),
      orderBy: sinon.stub().returnsThis(),
      first: sinon.stub().resolves(defaultTier),
      firstOrFail: sinon.stub().resolves(defaultTier),
    }
    sinon
      .stub(SubscriptionTier, 'query')
      .returns(tierQuery as unknown as ReturnType<typeof SubscriptionTier.query>)
    const selected = Promise.resolve([])
    const query = {
      where: sinon.stub().returnsThis(),
      whereNot: sinon.stub().returnsThis(),
      whereNotNull: sinon.stub().returnsThis(),
      orderBy: sinon.stub().returnsThis(),
      forUpdate: sinon.stub().returnsThis(),
      preload: sinon.stub().returnsThis(),
      then: selected.then.bind(selected),
    }
    const select = sinon
      .stub(Subscription, 'query')
      .returns(query as unknown as ReturnType<typeof Subscription.query>)

    assert.deepEqual(await new SubscriptionService().processExpiredSubscriptions(), [])
    assert.isTrue(transaction.calledOnce)
    assert.isTrue(select.calledOnceWithExactly({ client: trx }))
    assert.isTrue(query.orderBy.calledOnceWithExactly('id', 'asc'))
    assert.isTrue(query.forUpdate.calledOnceWithExactly())
  })

  test('expires local subscriptions and only reports overdue provider subscriptions', async ({
    assert,
  }) => {
    const trx = { rawQuery: sinon.stub().resolves() } as unknown as TransactionClientContract
    sinon
      .stub(db, 'transaction')
      .callsFake((async (callback: (client: TransactionClientContract) => Promise<void>) =>
        callback(trx)) as typeof db.transaction)
    const defaultTier = Object.assign(new SubscriptionTier(), { id: 1 })
    sinon.stub(SubscriptionTier, 'query').returns({
      where: sinon.stub().returnsThis(),
      firstOrFail: sinon.stub().resolves(defaultTier),
    } as unknown as ReturnType<typeof SubscriptionTier.query>)

    const createRow = (
      id: number,
      daysOverdue: number,
      providerId: string | null
    ): Subscription => {
      const row = new Subscription()
      Object.assign(row, {
        id,
        status: 'active',
        expiresAt: DateTime.now().minus({ days: daysOverdue }),
        providerSubscriptionId: providerId,
      })
      row.$setRelated('tier', Object.assign(new SubscriptionTier(), { name: 'Professional' }))
      row.$setRelated(
        'tenant',
        Object.assign(new Tenant(), {
          id: id * 10,
          name: `Workspace ${id}`,
          owner: { email: `owner${id}@example.test`, fullName: null },
        })
      )
      return row
    }
    const local = createRow(1, 1, null)
    const renewing = createRow(2, 1, 'sub_renewing')
    const overdue = createRow(3, 5, 'sub_overdue')
    const selected = Promise.resolve([local, renewing, overdue])
    sinon.stub(Subscription, 'query').returns({
      where: sinon.stub().returnsThis(),
      whereNot: sinon.stub().returnsThis(),
      whereNotNull: sinon.stub().returnsThis(),
      orderBy: sinon.stub().returnsThis(),
      forUpdate: sinon.stub().returnsThis(),
      preload: sinon.stub().returnsThis(),
      then: selected.then.bind(selected),
    } as unknown as ReturnType<typeof Subscription.query>)
    sinon.stub(Subscription.prototype, 'useTransaction').returnsThis()
    const save = sinon.stub(Subscription.prototype, 'save').resolvesThis()
    const warn = sinon.stub(logger, 'warn')

    const expired = await new SubscriptionService().processExpiredSubscriptions()

    assert.deepEqual(
      expired.map(({ tenantId }) => tenantId),
      [10]
    )
    assert.deepEqual(
      [local, renewing, overdue].map(({ status }) => status),
      ['expired', 'active', 'active']
    )
    // The expired row and the free one that replaces it
    assert.equal(save.callCount, 2)
    assert.isTrue(warn.calledOnce)
    assert.deepEqual(warn.firstCall.args[0], { subscriptionIds: [3] })
  })

  test('sends notice through the mail service', async ({ assert }) => {
    const send = sinon
      .stub(MailService.prototype, 'sendSubscriptionExpirationEmail')
      .resolves({ success: true, id: 'sent-message' })
    sinon.stub(console, 'warn')
    sinon.stub(console, 'log')

    await new SubscriptionService().sendExpirationEmail(subscription)

    assert.isTrue(
      send.calledOnceWithExactly(
        'owner@example.test',
        'there',
        { id: 7, name: 'Test workspace' },
        'Professional'
      )
    )
  })

  test('reports delivery failure', async ({ assert }) => {
    sinon
      .stub(MailService.prototype, 'sendSubscriptionExpirationEmail')
      .resolves({ success: false, error: 'Delivery rejected' })
    sinon.stub(console, 'warn')
    sinon.stub(console, 'log')

    await assert.rejects(
      () => new SubscriptionService().sendExpirationEmail(subscription),
      'Delivery rejected'
    )
  })

  test('names the default plan and explains how to select the workspace', async ({ assert }) => {
    const send = sinon.stub(MailService.prototype, 'send').resolves({ success: true })
    sinon.stub(console, 'warn')

    await new MailService().sendSubscriptionExpirationEmail(
      'owner@example.test',
      'Owner',
      { id: 42, name: 'Research & Design' },
      'Professional'
    )

    const [{ html, text }] = send.firstCall.args
    assert.include(html, 'default plan')
    assert.include(text, 'default plan')
    assert.include(html, 'Professional')
    assert.include(text, 'Professional')
    assert.include(
      html,
      'Select <strong>Research &amp; Design (#42)</strong> in the workspace switcher'
    )
    assert.include(text, 'Select Research & Design (#42) in the workspace switcher')
    assert.include(html, 'Open billing')
    assert.notInclude(text, 'Research &amp; Design')
  })
})

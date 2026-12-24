import { test } from '@japa/runner'
import sinon from 'sinon'
import type { HttpContext } from '@adonisjs/core/http'
import NotificationsController from '#controllers/notifications_controller'
import { notificationService } from '#services/notifications/notification_service'

function createCtx(id: string) {
  return {
    params: { id },
    auth: { user: { id: 7 } },
    tenant: { id: 42 },
    tenantDb: {},
    response: { badRequest: sinon.stub(), notFound: sinon.stub(), json: sinon.stub() },
  }
}

const INVALID_ID = {
  error: 'ValidationError',
  message: 'Notification id must be a positive integer',
}

test.group('NotificationsController', (group) => {
  group.each.teardown(() => sinon.restore())

  test('refuses the id {$self} without a query')
    .with(['abc', '0', '1.5', '2147483648'])
    .run(async ({ assert }, id) => {
      const find = sinon.stub(notificationService, 'findForRecipient')
      const markAsRead = sinon.stub(notificationService, 'markAsRead')

      for (const handler of ['show', 'markRead'] as const) {
        const ctx = createCtx(id)
        await new NotificationsController()[handler](ctx as unknown as HttpContext)
        assert.deepEqual(ctx.response.badRequest.args, [[INVALID_ID]])
      }

      assert.isFalse(find.called)
      assert.isFalse(markAsRead.called)
    })

  test('looks up the largest id', async ({ assert }) => {
    const find = sinon.stub(notificationService, 'findForRecipient').resolves(null)
    const ctx = createCtx('2147483647')

    await new NotificationsController().show(ctx as unknown as HttpContext)

    assert.equal(find.firstCall.args[0], 2147483647)
    assert.equal(ctx.response.notFound.firstCall.args[0].error, 'NotFound')
  })
})

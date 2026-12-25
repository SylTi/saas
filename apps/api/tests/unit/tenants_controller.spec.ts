import { test } from '@japa/runner'
import sinon from 'sinon'
import db from '@adonisjs/lucid/services/db'
import TenantsController from '#controllers/tenants_controller'
import { ACTIONS } from '#constants/permissions'
import Tenant from '#models/tenant'
import TenantMembership from '#models/tenant_membership'
import User from '#models/user'
import { auditEventEmitter } from '#services/audit_event_emitter'
import { systemOps } from '#services/system_operation_service'

const TENANT_ID = 42
const USER_ID = 7

const NOT_A_MEMBER = { error: 'Forbidden', message: 'You are not a member of this tenant' }

const GUARDED_HANDLERS = [
  {
    handler: 'show',
    action: ACTIONS.TENANT_READ,
    message: 'You do not have permission to view this tenant',
  },
  {
    handler: 'update',
    action: ACTIONS.TENANT_UPDATE,
    message: 'You do not have permission to update this tenant',
  },
  {
    handler: 'getQuotas',
    action: ACTIONS.TENANT_READ,
    message: 'You do not have permission to view this tenant quotas',
  },
  {
    handler: 'addMember',
    action: ACTIONS.MEMBER_ADD,
    message: 'You do not have permission to add members',
  },
  {
    handler: 'updateMemberRole',
    action: ACTIONS.MEMBER_UPDATE_ROLE,
    message: 'You do not have permission to update member roles',
  },
  {
    handler: 'removeMember',
    action: ACTIONS.MEMBER_REMOVE,
    message: 'You do not have permission to remove members',
  },
  {
    handler: 'destroy',
    action: ACTIONS.TENANT_DELETE,
    message: 'Only the tenant owner can delete the tenant',
  },
  {
    handler: 'sendInvitation',
    action: ACTIONS.INVITATION_SEND,
    message: 'You do not have permission to send invitations',
  },
  {
    handler: 'listInvitations',
    action: ACTIONS.INVITATION_LIST,
    message: 'You do not have permission to view invitations',
  },
  {
    handler: 'cancelInvitation',
    action: ACTIONS.INVITATION_CANCEL,
    message: 'You do not have permission to cancel invitations',
  },
] as const

function createCtx() {
  const user = new User()
  user.id = USER_ID
  return {
    auth: { user },
    params: { id: TENANT_ID, userId: 9, invitationId: 5 },
    request: {
      validateUsing: sinon.stub(),
      ip: () => '127.0.0.1',
      header: () => undefined,
      url: () => `/api/v1/tenants/${TENANT_ID}`,
    },
    response: { forbidden: sinon.stub(), notFound: sinon.stub(), gone: sinon.stub() },
  }
}

test.group('TenantsController access', (group) => {
  const sandbox = sinon.createSandbox()
  let emit: sinon.SinonStub
  let withTenantContext: sinon.SinonStub
  let withSystemContext: sinon.SinonStub

  group.each.setup(() => {
    emit = sandbox.stub(auditEventEmitter, 'emit')
    withTenantContext = sandbox.stub(systemOps, 'withTenantContext')
    withSystemContext = sandbox
      .stub(systemOps, 'withSystemContext')
      .callsFake((callback) => callback({} as never))
    const tenant = new Tenant()
    tenant.id = TENANT_ID
    sandbox.stub(Tenant, 'find').resolves(tenant)
  })
  group.each.teardown(() => sandbox.restore())

  function stubMembership(role: string | null): sinon.SinonStub {
    const membership = role ? new TenantMembership() : null
    membership?.merge({ id: 3, userId: USER_ID, tenantId: TENANT_ID, role: role as never })
    const where = sinon.stub()
    const query = { where, first: async () => membership }
    where.returns(query)
    sandbox.stub(TenantMembership, 'query').returns(query as never)
    return where
  }

  function assertRefused(
    assert: { isTrue(value: boolean): void; isFalse(value: boolean): void },
    ctx: ReturnType<typeof createCtx>,
    body: object
  ): void {
    assert.isTrue(ctx.response.forbidden.calledOnceWithExactly(body))
    assert.isFalse(ctx.request.validateUsing.called)
    assert.isFalse(withTenantContext.called)
  }

  test('{handler} refuses a user who is not a member')
    .with([...GUARDED_HANDLERS, { handler: 'switchTenant' as const }])
    .run(async ({ assert }, { handler }) => {
      const where = stubMembership(null)
      const ctx = createCtx()

      await new TenantsController()[handler](ctx as never)

      assertRefused(assert, ctx, NOT_A_MEMBER)
      assert.deepEqual(where.args, [
        ['userId', USER_ID],
        ['tenantId', TENANT_ID],
      ])
      assert.isFalse(emit.called)
    })

  test('{handler} refuses a role without the permission')
    .with([...GUARDED_HANDLERS])
    .run(async ({ assert }, { handler, action, message }) => {
      stubMembership('unknown-role')
      const ctx = createCtx()

      await new TenantsController()[handler](ctx as never)

      assertRefused(assert, ctx, { error: 'RbacDenied', message, deniedActions: [action] })
    })

  test('{handler} records the denied permission')
    .with([...GUARDED_HANDLERS])
    .run(async ({ assert }, { handler, action }) => {
      stubMembership('unknown-role')

      await new TenantsController()[handler](createCtx() as never)

      assert.isTrue(emit.calledOnce)
      assert.containsSubset(emit.firstCall.args[0], {
        type: 'rbac.permission.denied',
        tenantId: TENANT_ID,
        actor: { type: 'user', id: USER_ID },
        resource: { type: 'tenant', id: TENANT_ID },
        meta: { deniedActions: [action], path: `/api/v1/tenants/${TENANT_ID}` },
      })
    })

  test('a role with the permission is let through', async ({ assert }) => {
    stubMembership('admin')
    const ctx = createCtx()

    await new TenantsController().addMember(ctx as never)

    assert.isFalse(ctx.response.forbidden.called)
    assert.isTrue(ctx.response.gone.calledOnce)
    assert.isFalse(emit.called)
  })

  test('destroy reports a missing tenant before the membership', async ({ assert }) => {
    stubMembership(null)
    withSystemContext.resolves(null)
    const ctx = createCtx()

    await new TenantsController().destroy(ctx as never)

    assert.isTrue(
      ctx.response.notFound.calledOnceWithExactly({
        error: 'NotFound',
        message: 'Tenant not found',
      })
    )
    assert.isFalse(ctx.response.forbidden.called)
  })
})

test.group('TenantsController invitation details', (group) => {
  group.each.teardown(() => sinon.restore())

  test('an expired invitation is reported as when accepting it', async ({ assert }) => {
    const expired = { status: 'pending', expires_at: new Date(Date.now() - 1000) }
    const rawQuery = sinon.stub(db, 'rawQuery').resolves({ rows: [expired] } as never)
    const badRequest = sinon.stub()

    await new TenantsController().getInvitationByToken({
      params: { token: 'token' },
      response: { badRequest },
    } as never)

    assert.deepEqual(badRequest.args, [
      [{ error: 'InvalidInvitation', message: 'This invitation has expired' }],
    ])
    assert.equal(rawQuery.callCount, 2)
  })
})

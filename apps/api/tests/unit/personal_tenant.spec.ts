import { test } from '@japa/runner'
import sinon from 'sinon'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import Tenant from '#models/tenant'
import TenantMembership from '#models/tenant_membership'
import User from '#models/user'
import { createPersonalTenant } from '#services/personal_tenant'

test.group('createPersonalTenant', (group) => {
  group.each.teardown(() => sinon.restore())

  test('makes the user the owner of a new tenant, in the given transaction', async ({ assert }) => {
    const trx = {} as TransactionClientContract
    const tenant = new Tenant()
    tenant.id = 42
    const user = new User()
    user.id = 7
    const createTenant = sinon.stub(Tenant, 'createWithMainApp').resolves(tenant)
    const createMembership = sinon.stub(TenantMembership, 'create').resolves()
    const useTransaction = sinon.stub(user, 'useTransaction').returnsThis()
    const save = sinon.stub(user, 'save').callsFake(async () => {
      assert.equal(user.currentTenantId, 42)
      return user
    })

    const result = await createPersonalTenant(user, 'Ada', trx)

    assert.equal(result, tenant)
    const [attributes, client] = createTenant.firstCall.args
    assert.match(String(attributes.slug), /^personal-7-\d+$/)
    assert.deepInclude(attributes, {
      name: 'Ada',
      type: 'personal',
      ownerId: 7,
      balance: 0,
      balanceCurrency: 'usd',
    })
    assert.equal(client, trx)
    assert.isTrue(
      createMembership.calledOnceWithExactly(
        { userId: 7, tenantId: 42, role: 'owner' },
        { client: trx }
      )
    )
    assert.isTrue(useTransaction.calledOnceWithExactly(trx))
    assert.isTrue(save.calledOnce)
  })
})

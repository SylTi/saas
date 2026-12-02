import { test } from '@japa/runner'
import { pluginRegistry } from '@saas/plugins-core'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import sinon from 'sinon'
import Tenant from '#models/tenant'

test.group('Tenant provisioning', (group) => {
  group.each.teardown(() => sinon.restore())

  test('enables the configured main app in the workspace transaction', async ({ assert }) => {
    const tenant = new Tenant()
    tenant.id = 42
    const create = sinon.stub(Tenant, 'create').resolves(tenant)
    let activeTenantId = 0
    const rawQuery = sinon.stub().callsFake(async (query: string, bindings?: string[]) => {
      if (query.includes('app.tenant_id')) activeTenantId = Number(bindings?.[0] ?? 0)
    })
    const insert = sinon.stub().callsFake(async () => {
      assert.equal(activeTenantId, tenant.id)
    })
    const table = sinon.stub().withArgs('plugin_states').returns({ insert })
    const trx = { rawQuery, table } as unknown as TransactionClientContract
    sinon.stub(pluginRegistry, 'getByTier').returns([
      {
        manifest: { pluginId: 'configured-app', version: '2.1.0', tier: 'main-app' },
        status: 'active',
      } as ReturnType<typeof pluginRegistry.getByTier>[number],
    ])

    const input = { name: 'Test workspace', slug: 'test-workspace' }
    const result = await Tenant.createWithMainApp(input, trx)

    assert.equal(result, tenant)
    assert.equal(activeTenantId, 0)
    assert.isTrue(create.calledOnceWithExactly(input, { client: trx }))
    assert.isTrue(
      insert.calledOnceWithExactly({
        tenant_id: 42,
        plugin_id: 'configured-app',
        version: '2.1.0',
        enabled: true,
      })
    )
  })
})

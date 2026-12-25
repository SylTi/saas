import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import RemoveRequestData from '#database/migrations/1769480000001_remove_request_data_from_plugin_configs'
import { truncateAllTables } from '../bootstrap.js'
import { createTenant } from './helpers/plugin_purchase_fixtures.js'

const PLUGIN_ID = 'config-cleanup'

function requestData(pluginId: string): Record<string, unknown> {
  return {
    params: { pluginId },
    headers: { 'host': 'app.example.com', 'cookie': 'session=secret', 'x-tenant-id': '1' },
    cookies: { session: 'secret' },
  }
}

test.group('Migration: remove request data from plugin configs', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  async function store(tenantId: number, pluginId: string, config: unknown): Promise<void> {
    await db
      .connection('postgres_admin')
      .table('plugin_states')
      .insert({
        tenant_id: tenantId,
        plugin_id: pluginId,
        version: '1.0.0',
        enabled: true,
        config: config === null ? null : JSON.stringify(config),
      })
  }

  /** Run the migration as a role that is subject to RLS */
  async function migrate(): Promise<void> {
    await db.transaction(async (trx) => {
      await trx.rawQuery('SET LOCAL ROLE app_user')
      await new RemoveRequestData(trx, 'remove_request_data_from_plugin_configs', false).execUp()
    })
  }

  async function storedConfigs(): Promise<unknown[]> {
    const rows = await db
      .connection('postgres_admin')
      .from('plugin_states')
      .select('config')
      .orderBy('id')
    return rows.map(({ config }) => config)
  }

  test('removes the stored request of every tenant and keeps the settings', async ({ assert }) => {
    const { tenant: first } = await createTenant()
    const { tenant: second } = await createTenant()
    await store(first.id, PLUGIN_ID, { region: 'eu', ...requestData(PLUGIN_ID) })
    await store(second.id, PLUGIN_ID, requestData(PLUGIN_ID))

    await migrate()
    assert.deepEqual(await storedConfigs(), [{ region: 'eu' }, {}])

    await migrate()
    assert.deepEqual(await storedConfigs(), [{ region: 'eu' }, {}])
  })

  test('keeps settings that only share the names of the request data', async ({ assert }) => {
    const { tenant } = await createTenant()
    const { params, headers, cookies } = requestData('settings')
    const configs = [
      null,
      { headers: { 'x-api-version': '2' } },
      { headers, cookies },
      { params: { pluginId: 'another-plugin' }, headers, cookies },
      { params: { pluginId: 'settings-4', page: 1 }, headers, cookies },
      { params: { pluginId: 'settings-5' }, headers: { 'x-api-version': '2' }, cookies },
      { params, headers, cookies: true },
    ]
    for (const [index, config] of configs.entries()) {
      await store(tenant.id, index === 6 ? 'settings' : `settings-${index}`, config)
    }

    await migrate()

    assert.deepEqual(await storedConfigs(), configs)
  })

  test('does nothing on an empty table', async ({ assert }) => {
    await migrate()

    assert.deepEqual(await storedConfigs(), [])
  })
})

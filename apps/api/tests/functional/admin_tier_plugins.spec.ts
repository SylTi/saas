import { test } from '@japa/runner'
import request from 'supertest'
import { pluginRegistry, type PluginManifest } from '@saas/plugins-core'
import SubscriptionTier from '#models/subscription_tier'
import { truncateAllTables } from '../bootstrap.js'
import { adminCookies } from './helpers/admin_access.js'

const BASE_URL = `http://${process.env.HOST}:${process.env.PORT}/api/v1`
const PLUGINS = ['tier-admin-alpha', 'tier-admin-beta']

function manifest(pluginId: string): PluginManifest {
  return {
    pluginId,
    packageName: `@plugins/${pluginId}`,
    version: '1.0.0',
    tier: 'B',
    displayName: `Display ${pluginId}`,
    requestedCapabilities: [],
  }
}

type TierBody = {
  id: number
  slug: string
  plugins: string[]
  inheritedPlugins: Array<{
    pluginId: string
    fromTier: { id: number; slug: string; name: string }
  }>
}

test.group('Admin tiers - included plugins', (group) => {
  let cookies: string[]

  group.setup(() => {
    for (const pluginId of PLUGINS) pluginRegistry.register(manifest(pluginId))
    return () => PLUGINS.forEach((pluginId) => pluginRegistry.unregister(pluginId))
  })

  group.each.setup(async () => {
    await truncateAllTables()
    cookies = await adminCookies()
  })

  function update(slug: string, body: object): Promise<request.Response> {
    return SubscriptionTier.findBySlugOrFail(slug).then((tier) =>
      request(BASE_URL).put(`/admin/tiers/${tier.id}`).set('Cookie', cookies).send(body)
    )
  }

  async function listTiers(): Promise<Map<string, TierBody>> {
    const response = await request(BASE_URL).get('/admin/tiers').set('Cookie', cookies).expect(200)
    return new Map((response.body.data as TierBody[]).map((tier) => [tier.slug, tier]))
  }

  async function ownPlugins(slug: string): Promise<string[] | undefined> {
    const tiers = await listTiers()
    return tiers.get(slug)?.plugins
  }

  test('lists the plugins a tier can include, without the main app', async ({ assert }) => {
    const response = await request(BASE_URL)
      .get('/admin/tiers/plugins')
      .set('Cookie', cookies)
      .expect(200)
    const plugins: Array<{ pluginId: string }> = response.body.data

    assert.deepInclude(plugins, { pluginId: PLUGINS[0], displayName: `Display ${PLUGINS[0]}` })
    const mainApps = pluginRegistry.getByTier('main-app').map(({ manifest: m }) => m.pluginId)
    assert.isNotEmpty(mainApps)
    for (const pluginId of mainApps) {
      assert.notInclude(
        plugins.map((plugin) => plugin.pluginId),
        pluginId
      )
    }
  })

  test('a tier shows its own plugins and those it inherits, with the tier they come from', async ({
    assert,
  }) => {
    const tier1 = await SubscriptionTier.findBySlugOrFail('tier1')

    const response = await update('tier1', { plugins: [PLUGINS[0]] })
    assert.equal(response.status, 200)
    assert.deepEqual(response.body.data.plugins, [PLUGINS[0]])
    assert.deepEqual(response.body.data.inheritedPlugins, [])
    await update('tier2', { plugins: [PLUGINS[1]] }).then(({ status }) => assert.equal(status, 200))

    const tiers = await listTiers()
    assert.deepEqual(tiers.get('free')?.plugins, [])
    assert.deepEqual(tiers.get('free')?.inheritedPlugins, [])
    assert.deepEqual(tiers.get('tier2')?.plugins, [PLUGINS[1]])
    assert.deepEqual(tiers.get('tier2')?.inheritedPlugins, [
      { pluginId: PLUGINS[0], fromTier: { id: tier1.id, slug: 'tier1', name: tier1.name } },
    ])
  })

  test('the plugins of a tier are replaced, and kept when the request leaves them out', async ({
    assert,
  }) => {
    await update('tier2', { plugins: PLUGINS })
    await update('tier2', { name: 'Tier 2' })
    assert.deepEqual(await ownPlugins('tier2'), PLUGINS)

    await update('tier2', { plugins: [] })
    assert.deepEqual(await ownPlugins('tier2'), [])
  })

  test('refuses {name}')
    .with([
      { name: 'an unknown plugin', plugins: ['not-registered'] },
      { name: 'a duplicate', plugins: [PLUGINS[0], PLUGINS[0]] },
      { name: 'the main app', plugins: ['main-app'] },
    ])
    .run(async ({ assert }, { plugins }) => {
      const response = await update('tier1', { plugins })

      assert.equal(response.status, 422)
      assert.deepEqual(await ownPlugins('tier1'), [])
    })

  test('a new tier is created with its plugins', async ({ assert }) => {
    const response = await request(BASE_URL)
      .post('/admin/tiers')
      .set('Cookie', cookies)
      .send({ slug: 'tier3', name: 'Tier 3', level: 3, plugins: [PLUGINS[1]] })
      .expect(201)

    try {
      assert.deepEqual(response.body.data.plugins, [PLUGINS[1]])
      assert.deepEqual(response.body.data.inheritedPlugins, [])

      await update('tier1', { plugins: [PLUGINS[0]] })
      const tiers = await listTiers()
      assert.deepEqual(
        tiers.get('tier3')?.inheritedPlugins.map(({ pluginId }) => pluginId),
        [PLUGINS[0]]
      )
    } finally {
      const created = await SubscriptionTier.findBy('slug', 'tier3')
      await created?.delete()
    }
  })
})

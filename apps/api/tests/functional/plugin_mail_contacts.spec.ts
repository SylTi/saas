import { test } from '@japa/runner'
import request from 'supertest'
import sinon from 'sinon'
import type { HttpContext } from '@adonisjs/core/http'
import {
  PluginMailContactsError,
  hookRegistry,
  pluginRegistry,
  type PluginMailContactsService,
  type PluginManifest,
  type ServerPluginContext,
} from '@saas/plugins-core'
import MailContactsService from '#services/mail_contacts_service'
import { mountPluginFixture } from './helpers/plugin_fixtures.js'
import { BASE_URL } from './helpers/plugin_purchase_fixtures.js'

const PLUGIN_ID = 'mail-contacts'
const BARE_ID = 'mail-contacts-bare'
const MAIN_APP_ID = 'mail-contacts-main-app'

function manifest(
  pluginId: string,
  capabilities: string[],
  tier: PluginManifest['tier'] = 'C'
): PluginManifest {
  return {
    pluginId,
    packageName: `@plugins/${pluginId}`,
    version: '1.0.0',
    tier,
    requestedCapabilities: ['app:routes', ...capabilities].map((capability) => ({
      capability: capability as PluginManifest['requestedCapabilities'][number]['capability'],
      reason: 'Test',
    })),
  }
}

let contactsWithoutCapability: PluginMailContactsService | null | undefined

// A newsletter opt-in on a public route that no tenant owns
async function registerSubscribeRoute({ routes, mailContacts }: ServerPluginContext) {
  await routes.post(
    '/public/subscribe',
    async (ctx) => {
      const { request: req, response } = ctx as unknown as HttpContext
      try {
        response.ok(await mailContacts!.add(req.input('email')))
      } catch (error) {
        if (!(error instanceof PluginMailContactsError)) throw error
        response.badRequest({ error: error.code, retryable: error.retryable })
      }
    },
    { public: true, tenantless: true }
  )
}

await mountPluginFixture(
  manifest(PLUGIN_ID, ['core:service:mail:contacts']),
  registerSubscribeRoute
)
await mountPluginFixture(
  manifest(MAIN_APP_ID, ['ui:design:global', 'core:service:mail:contacts'], 'main-app'),
  registerSubscribeRoute
)
await mountPluginFixture(manifest(BARE_ID, ['core:service:mail:send']), ({ mailContacts }) => {
  contactsWithoutCapability = mailContacts
})

test.group('Plugin mail contacts facade', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.teardown(() => sandbox.restore())

  group.teardown(() => {
    for (const pluginId of [PLUGIN_ID, BARE_ID, MAIN_APP_ID]) {
      hookRegistry.removeAllPluginHooks(pluginId)
      pluginRegistry.unregister(pluginId)
    }
  })

  test('a tenantless public route adds the address to the provider list', async ({ assert }) => {
    const run = sandbox.stub(MailContactsService.prototype, 'run').resolves({ status: 'done' })

    const response = await request(BASE_URL)
      .post(`/api/v1/apps/${PLUGIN_ID}/public/subscribe`)
      .send({ email: 'lead@example.com' })
      .expect(200)

    assert.deepEqual(response.body, { done: true })
    assert.deepEqual(run.firstCall.args, ['add', 'lead@example.com'])
  })

  test('a failure reaches the plugin as a PluginMailContactsError', async ({ assert }) => {
    sandbox
      .stub(MailContactsService.prototype, 'run')
      .resolves({ status: 'failed', error: 'HTTP 503', retryable: true })

    const response = await request(BASE_URL)
      .post(`/api/v1/apps/${PLUGIN_ID}/public/subscribe`)
      .send({ email: 'lead@example.com' })
      .expect(400)

    assert.deepEqual(response.body, { error: 'E_CONTACTS_DELIVERY', retryable: true })
  })

  test('a Tier C plugin without the capability gets no contacts service', async ({ assert }) => {
    assert.isNull(contactsWithoutCapability)
  })

  test('the main-app gets the contacts service, as a Tier C plugin does', async ({ assert }) => {
    const run = sandbox.stub(MailContactsService.prototype, 'run').resolves({ status: 'done' })

    await request(BASE_URL)
      .post(`/api/v1/apps/${MAIN_APP_ID}/public/subscribe`)
      .send({ email: 'lead@example.com' })
      .expect(200)

    assert.isTrue(run.calledOnce)
  })

  test('a Tier B plugin cannot request the capability', async ({ assert }) => {
    const result = pluginRegistry.register(
      manifest('mail-contacts-tier-b', ['core:service:mail:contacts'], 'B')
    )

    assert.isFalse(result.success)
    assert.include(
      result.errors,
      'Only Tier C and main-app plugins can request core:* capabilities. Found: core:service:mail:contacts'
    )
  })
})

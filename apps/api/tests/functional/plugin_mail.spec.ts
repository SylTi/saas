import { test } from '@japa/runner'
import request from 'supertest'
import sinon from 'sinon'
import type { HttpContext } from '@adonisjs/core/http'
import {
  PluginMailError,
  hookRegistry,
  pluginRegistry,
  type PluginMailService,
  type PluginManifest,
  type ServerPluginContext,
} from '@saas/plugins-core'
import MailService from '#services/mail_service'
import { mountPluginFixture } from './helpers/plugin_fixtures.js'
import { BASE_URL } from './helpers/plugin_purchase_fixtures.js'

const PLUGIN_ID = 'mail-sender'
const BARE_ID = 'mail-sender-bare'
const MAIN_APP_ID = 'mail-main-app'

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

let mailWithoutCapability: PluginMailService | null | undefined

// A lead form on a public route that no tenant owns
async function registerResultRoute({ routes, mail }: ServerPluginContext): Promise<void> {
  await routes.post(
    '/public/result',
    async (ctx) => {
      const { request: req, response } = ctx as unknown as HttpContext
      try {
        const result = await mail!.send({
          to: req.input('email'),
          subject: 'Your result',
          html: '<p>42</p>',
        })
        response.ok(result)
      } catch (error) {
        if (!(error instanceof PluginMailError)) throw error
        response.badRequest({ error: error.code })
      }
    },
    { public: true, tenantless: true }
  )
}

await mountPluginFixture(manifest(PLUGIN_ID, ['core:service:mail:send']), registerResultRoute)
await mountPluginFixture(
  manifest(MAIN_APP_ID, ['ui:design:global', 'core:service:mail:send'], 'main-app'),
  registerResultRoute
)
await mountPluginFixture(manifest(BARE_ID, []), ({ mail }) => {
  mailWithoutCapability = mail
})

test.group('Plugin mail facade', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.teardown(() => sandbox.restore())

  group.teardown(() => {
    for (const pluginId of [PLUGIN_ID, BARE_ID, MAIN_APP_ID]) {
      hookRegistry.removeAllPluginHooks(pluginId)
      pluginRegistry.unregister(pluginId)
    }
  })

  test('a tenantless public route sends through the core mail service', async ({ assert }) => {
    const send = sandbox.stub(MailService.prototype, 'send').resolves({ success: true, id: 'm-1' })

    const response = await request(BASE_URL)
      .post(`/api/v1/apps/${PLUGIN_ID}/public/result`)
      .send({ email: 'lead@example.com' })
      .expect(200)

    assert.deepEqual(response.body, { id: 'm-1' })
    assert.deepEqual(send.firstCall.args[0], {
      to: ['lead@example.com'],
      subject: 'Your result',
      html: '<p>42</p>',
      text: undefined,
    })
  })

  test('a refused message reaches the plugin as a PluginMailError', async ({ assert }) => {
    const send = sandbox.stub(MailService.prototype, 'send')

    const response = await request(BASE_URL)
      .post(`/api/v1/apps/${PLUGIN_ID}/public/result`)
      .send({ email: 'not-an-address' })
      .expect(400)

    assert.deepEqual(response.body, { error: 'E_MAIL_INVALID' })
    assert.isFalse(send.called)
  })

  test('a Tier C plugin without the capability gets no mail service', async ({ assert }) => {
    assert.isNull(mailWithoutCapability)
  })

  test('the main-app gets the mail service, as a Tier C plugin does', async ({ assert }) => {
    const send = sandbox.stub(MailService.prototype, 'send').resolves({ success: true, id: 'm-2' })

    const response = await request(BASE_URL)
      .post(`/api/v1/apps/${MAIN_APP_ID}/public/result`)
      .send({ email: 'lead@example.com' })
      .expect(200)

    assert.deepEqual(response.body, { id: 'm-2' })
    assert.deepEqual(send.firstCall.args[0].to, ['lead@example.com'])
  })

  test('a Tier B plugin cannot request the capability', async ({ assert }) => {
    const result = pluginRegistry.register(manifest('mail-tier-b', ['core:service:mail:send'], 'B'))

    assert.isFalse(result.success)
    assert.include(
      result.errors,
      'Only Tier C and main-app plugins can request core:* capabilities. Found: core:service:mail:send'
    )
  })
})

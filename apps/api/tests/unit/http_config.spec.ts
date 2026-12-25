import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { defineConfig } from '@adonisjs/core/http'
import { http } from '#config/app'
import limiterConfig from '#config/limiter'
import shieldConfig from '#config/shield'

test.group('Proxy trust', () => {
  test('trusts loopback proxies only by default', ({ assert }) => {
    assert.isTrue(http.trustProxy('127.0.0.1', 0))
    assert.isTrue(http.trustProxy('::1', 0))
    assert.isFalse(http.trustProxy('10.0.0.1', 0))
    assert.isFalse(http.trustProxy('203.0.113.7', 0))
  })

  test('accepts the list format documented for TRUST_PROXY', ({ assert }) => {
    const { trustProxy } = defineConfig({ trustProxy: 'loopback, 10.0.0.0/8' })

    assert.isTrue(trustProxy('127.0.0.1', 0))
    assert.isTrue(trustProxy('10.1.2.3', 0))
    assert.isFalse(trustProxy('203.0.113.7', 0))
  })

  test('refuses {$self}, which would trust every client')
    .with(['true', '*', '0.0.0.0/0', '::/0'])
    .run(({ assert }, value) => {
      assert.throws(() => defineConfig({ trustProxy: value }))
    })
})

test.group('Limiter store', () => {
  test('defaults to memory and offers the shared database store', async ({ assert }) => {
    const config = await limiterConfig.resolver(app)

    assert.equal(config.default, 'memory')
    assert.isFunction(config.stores.memory)
    assert.isFunction(config.stores.database)
  })

  test('gives the database store its own connection pool', async ({ assert }) => {
    await limiterConfig.resolver(app)
    const db = await app.container.make('lucid.db')

    const primary = db.manager.get(db.primaryConnectionName)!.config
    const limiter = db.manager.get('limiter')!.config
    assert.deepEqual(limiter.connection, primary.connection)
    assert.deepEqual(limiter.pool, { min: 0, max: 5 })
  })
})

test.group('Shield config', () => {
  test('leaves the headers set by security_headers_middleware alone', ({ assert }) => {
    assert.isFalse(shieldConfig.csp.enabled)
    assert.isFalse(shieldConfig.hsts.enabled)
    assert.isFalse(shieldConfig.xFrame.enabled)
    assert.isFalse(shieldConfig.contentTypeSniffing.enabled)
  })
})

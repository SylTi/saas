import { test } from '@japa/runner'
import sinon from 'sinon'
import type { ApplicationService } from '@adonisjs/core/types'
import DatabaseRoleProvider from '#providers/database_role_provider'
import env from '#start/env'

interface FakeLogger {
  warn: sinon.SinonStub
  fatal: sinon.SinonStub
}

function createProvider(query: sinon.SinonStub): {
  provider: DatabaseRoleProvider
  logger: FakeLogger
} {
  const logger = { warn: sinon.stub(), fatal: sinon.stub() }
  const db = { connection: () => ({ rawQuery: query }) }
  const app = {
    container: { make: async (name: string) => (name === 'logger' ? logger : db) },
  }
  return { provider: new DatabaseRoleProvider(app as unknown as ApplicationService), logger }
}

function roleQuery(bypassesRls: boolean): sinon.SinonStub {
  return sinon.stub().resolves({
    rows: [{ name: 'some_role', bypasses_rls: bypassesRls, owns_tables: false }],
  })
}

test.group('DatabaseRoleProvider', (group) => {
  const sandbox = sinon.createSandbox()
  group.each.teardown(() => sandbox.restore())

  function setEnforcement(enabled: boolean): void {
    sandbox
      .stub(env, 'get')
      .withArgs('DB_ENFORCE_RLS')
      .returns(enabled as never)
  }

  test('stops startup when enforcement is on and the role bypasses RLS', async ({ assert }) => {
    setEnforcement(true)
    const exitStub = sandbox.stub(process, 'exit')
    const consoleStub = sandbox.stub(console, 'error')
    const { provider, logger } = createProvider(roleQuery(true))

    await provider.boot()

    assert.isTrue(exitStub.calledOnceWithExactly(1))
    assert.isTrue(consoleStub.calledWith('[DATABASE ROLE]'))
    assert.isTrue(logger.fatal.calledOnce)
  })

  test('logs one warning and starts when enforcement is off', async ({ assert }) => {
    setEnforcement(false)
    const exitStub = sandbox.stub(process, 'exit')
    const { provider, logger } = createProvider(roleQuery(true))

    await provider.boot()

    assert.isTrue(exitStub.notCalled)
    assert.isTrue(logger.warn.calledOnce)
  })

  test('is silent for a restricted role', async ({ assert }) => {
    setEnforcement(true)
    const exitStub = sandbox.stub(process, 'exit')
    const { provider, logger } = createProvider(roleQuery(false))

    await provider.boot()

    assert.isTrue(exitStub.notCalled)
    assert.isTrue(logger.warn.notCalled)
  })

  test('a failed check only stops startup when enforcement is on', async ({ assert }) => {
    const failing = sinon.stub().rejects(new Error('connection refused'))
    const { provider, logger } = createProvider(failing)

    const get = sandbox.stub(env, 'get').withArgs('DB_ENFORCE_RLS')
    get.returns(false as never)
    await provider.boot()
    assert.isTrue(logger.warn.calledOnce)

    get.returns(true as never)
    await assert.rejects(() => provider.boot(), 'connection refused')
  })
})

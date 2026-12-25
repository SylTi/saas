import { test } from '@japa/runner'
import sinon from 'sinon'
import type { ApplicationService } from '@adonisjs/core/types'
import { resolvePluginMigrationDirsSync } from '@saas/config/plugins/migrations'
import PluginMigrationHistoryProvider from '#providers/plugin_migration_history_provider'

interface FakeCommand {
  commandName: string
  connection?: string
  logger: { info: sinon.SinonStub }
}

type ExecutingHook = (command: FakeCommand) => Promise<void>

interface HistoryRow {
  id: number
  name: string
}

/**
 * Database whose migration history is `rows`, or that has no history table when null.
 */
function createHistoryQuery(rows: HistoryRow[] | null): sinon.SinonStub {
  return sinon.stub().callsFake(async (sql: string) => {
    if (sql.includes('to_regclass')) {
      return { rows: [{ name: rows ? 'adonis_schema' : null }] }
    }
    return { rows: sql.startsWith('SELECT') ? rows : [] }
  })
}

async function registerHook(rawQuery: sinon.SinonStub): Promise<{
  hook: ExecutingHook
  connection: sinon.SinonStub
}> {
  const executing = sinon.stub()
  const connection = sinon.stub().returns({ rawQuery })
  const db = {
    primaryConnectionName: 'postgres',
    manager: { has: (name: string) => name.startsWith('postgres') },
    connection,
  }
  const app = {
    container: { make: async (name: string) => (name === 'ace' ? { executing } : db) },
  }
  await new PluginMigrationHistoryProvider(app as unknown as ApplicationService).start()
  return { hook: executing.firstCall.args[0] as ExecutingHook, connection }
}

function createCommand(commandName: string, connection?: string): FakeCommand {
  return { commandName, connection, logger: { info: sinon.stub() } }
}

test.group('PluginMigrationHistoryProvider', () => {
  test('ignores commands that do not run migrations', async ({ assert }) => {
    const rawQuery = createHistoryQuery([])
    const { hook } = await registerHook(rawQuery)

    await hook(createCommand('db:seed'))

    assert.isTrue(rawQuery.notCalled)
  })

  test('does nothing on a database that never ran a migration', async ({ assert }) => {
    const rawQuery = createHistoryQuery(null)
    const { hook } = await registerHook(rawQuery)
    const command = createCommand('migration:run')

    await hook(command)

    assert.isTrue(rawQuery.calledOnce)
    assert.isTrue(command.logger.info.notCalled)
  })

  test('relocates records of another checkout and leaves core records alone', async ({
    assert,
  }) => {
    const [plugin] = resolvePluginMigrationDirsSync().filter(({ pluginId }) => pluginId === 'notes')
    const currentDir = plugin.migrationDir.replaceAll('\\', '/')
    const suffix = currentDir.slice(currentDir.lastIndexOf('/plugins/notes/'))
    const rawQuery = createHistoryQuery([
      { id: 1, name: 'database/migrations/1_create_users_table' },
      { id: 2, name: `/srv/releases/41${suffix}/001_create_notes_table` },
    ])
    const { hook } = await registerHook(rawQuery)
    const command = createCommand('migration:run')

    await hook(command)

    const updates = rawQuery.getCalls().filter(({ args }) => String(args[0]).startsWith('UPDATE'))
    assert.lengthOf(updates, 1)
    assert.deepEqual(updates[0].args[1], [`${currentDir}/001_create_notes_table`, 2])
    assert.isTrue(command.logger.info.calledOnce)
  })

  test('uses the connection given to the command, and skips an unknown one', async ({ assert }) => {
    const { hook, connection } = await registerHook(createHistoryQuery(null))

    await hook(createCommand('migration:run', 'postgres_admin'))
    await hook(createCommand('migration:run', 'nope'))

    assert.isTrue(connection.calledOnceWithExactly('postgres_admin'))
  })
})

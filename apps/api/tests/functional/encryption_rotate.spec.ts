/**
 * Functional tests for encryption:rotate (real test database)
 */

import { test } from '@japa/runner'
import ace from '@adonisjs/core/services/ace'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import OAuthAccount from '#models/oauth_account'
import User from '#models/user'
import { encryptedColumnRegistry, type EncryptedColumn } from '#services/encrypted_columns'
import { EncryptionService, encryptionService } from '#services/encryption_service'
import EncryptionRotate from '../../commands/encryption_rotate.js'
import { truncateAllTables } from '../bootstrap.js'

const OLD_KEY = 'old-master-key-at-least-32-characters-long'
const NEW_KEY = 'new-master-key-at-least-32-characters-long'

/**
 * Point the shared service at another ENCRYPTION_MASTER_KEY, as a restart would.
 */
function restartWithMasterKey(masterKey: string | undefined): void {
  env.set('ENCRYPTION_MASTER_KEY', masterKey)
  if (masterKey === undefined) {
    delete process.env.ENCRYPTION_MASTER_KEY
  }
  Reflect.set(encryptionService, '_initialized', false)
}

async function runRotation(argv: string[] = []): Promise<EncryptionRotate> {
  const command = await ace.create(EncryptionRotate, argv)
  await command.exec()
  return command
}

/**
 * Encrypt the way deployments did when key IDs were positional (tagged k1).
 */
function legacyEncrypt(plaintext: string, key = OLD_KEY): string {
  return new EncryptionService(key).encrypt(plaintext)
}

async function createUserWithStoredSecret(email: string, storedSecret: string): Promise<number> {
  const user = await User.create({
    email,
    password: 'password123',
    role: 'user',
    emailVerified: true,
    mfaEnabled: true,
  })
  await db.from('users').where('id', user.id).update({ mfa_secret: storedSecret })
  return user.id
}

async function storedMfaSecret(userId: number): Promise<string> {
  const row = await db.from('users').where('id', userId).firstOrFail()
  return row.mfa_secret
}

test.group('encryption:rotate', (group) => {
  const originalMasterKey = env.get('ENCRYPTION_MASTER_KEY')

  group.each.setup(async () => {
    await truncateAllTables()
    ace.ui.switchMode('raw')
    restartWithMasterKey(`${NEW_KEY},${OLD_KEY}`)

    return () => {
      ace.ui.switchMode('normal')
      restartWithMasterKey(originalMasterKey)
    }
  })

  test('moves MFA and OAuth secrets to the new key', async ({ assert }) => {
    const userId = await createUserWithStoredSecret('mfa@example.com', legacyEncrypt('MFASECRET'))
    const account = await OAuthAccount.create({
      userId,
      provider: 'github',
      providerUserId: 'gh-1',
      accessToken: legacyEncrypt('access'),
      refreshToken: legacyEncrypt('refresh'),
    })

    const command = await runRotation()
    command.assertSucceeded()

    restartWithMasterKey(NEW_KEY)
    const user = await User.findOrFail(userId)
    const reloaded = await OAuthAccount.findOrFail(account.id)
    assert.equal(user.mfaSecret, 'MFASECRET')
    assert.equal(reloaded.accessToken, 'access')
    assert.equal(reloaded.refreshToken, 'refresh')
  })

  test('processes every row across batches and leaves rotated rows alone', async ({ assert }) => {
    const ids: number[] = []
    for (let i = 0; i < 5; i++) {
      ids.push(
        await createUserWithStoredSecret(`batch-${i}@example.com`, legacyEncrypt(`SECRET${i}`))
      )
    }

    const first = await runRotation(['--batch-size=2'])
    first.assertSucceeded()
    const rotated = await Promise.all(ids.map(storedMfaSecret))
    const second = await runRotation(['--batch-size=2'])
    second.assertSucceeded()
    assert.deepEqual(await Promise.all(ids.map(storedMfaSecret)), rotated)

    restartWithMasterKey(NEW_KEY)
    const users = await User.query().whereIn('id', ids).orderBy('id')
    assert.deepEqual(
      users.map((user) => user.mfaSecret),
      ['SECRET0', 'SECRET1', 'SECRET2', 'SECRET3', 'SECRET4']
    )
  })

  test('dry run reports without writing', async ({ assert }) => {
    const stored = legacyEncrypt('MFASECRET')
    const userId = await createUserWithStoredSecret('dry-run@example.com', stored)

    const command = await runRotation(['--dry-run'])

    command.assertSucceeded()
    assert.equal(await storedMfaSecret(userId), stored)
  })

  test('exits non-zero when a row fails and still rotates the others', async ({ assert }) => {
    const unreadable = legacyEncrypt('LOST', 'some-other-key-at-least-32-characters-long')
    const brokenId = await createUserWithStoredSecret('broken@example.com', unreadable)
    const healthyId = await createUserWithStoredSecret('healthy@example.com', legacyEncrypt('OK'))

    const command = await runRotation()

    command.assertExitCode(1)
    assert.equal(await storedMfaSecret(brokenId), unreadable)
    restartWithMasterKey(NEW_KEY)
    const healthy = await User.findOrFail(healthyId)
    assert.equal(healthy.mfaSecret, 'OK')
  })

  test('does not overwrite a value changed during rotation', async ({ assert }) => {
    const userId = await createUserWithStoredSecret('race@example.com', legacyEncrypt('BEFORE'))
    const concurrentValue = legacyEncrypt('AFTER')

    // Commit another write between the command's read of the row and its update
    const command = await ace.create(EncryptionRotate, ['--table=users'])
    const processRow = Reflect.get(command, 'processRow') as (...args: unknown[]) => Promise<void>
    Reflect.set(command, 'processRow', async (...args: unknown[]): Promise<void> => {
      await db.from('users').where('id', userId).update({ mfa_secret: concurrentValue })
      await processRow.apply(command, args)
    })
    await command.exec()

    command.assertExitCode(1)
    assert.equal(await storedMfaSecret(userId), concurrentValue)
  })
})

test.group('encryption:rotate with columns of an optional module', (group) => {
  const originalMasterKey = env.get('ENCRYPTION_MASTER_KEY')
  const originalLoader = Reflect.get(encryptedColumnRegistry, 'loadExtension')
  const TABLE = 'test_extension_secrets'
  const adminSchema = () => db.connection('postgres_admin').schema

  const buildAad = (tenantId: unknown): string =>
    EncryptionService.buildAAD({ tenantId: tenantId as number, table: TABLE, field: 'secret' })

  const extensionColumn = (table: string): EncryptedColumn => ({
    table,
    column: 'secret',
    idColumn: 'id',
    tenantIdColumn: 'tenant_id',
    aadTemplate: (row) => buildAad(row.tenant_id),
  })

  function installExtension(load: () => Promise<EncryptedColumn[]>): void {
    Reflect.set(encryptedColumnRegistry, 'loadExtension', load)
  }

  group.each.setup(async () => {
    await truncateAllTables()
    ace.ui.switchMode('raw')
    restartWithMasterKey(`${NEW_KEY},${OLD_KEY}`)

    return async () => {
      Reflect.set(encryptedColumnRegistry, 'loadExtension', originalLoader)
      ace.ui.switchMode('normal')
      restartWithMasterKey(originalMasterKey)
      await adminSchema().dropTableIfExists(TABLE)
    }
  })

  test('rotates a registered column with its own AAD, next to the core ones', async ({
    assert,
  }) => {
    await adminSchema().dropTableIfExists(TABLE)
    await adminSchema().createTable(TABLE, (table) => {
      table.increments('id')
      table.integer('tenant_id').notNullable()
      table.text('secret')
    })
    await db
      .connection('postgres_admin')
      .table(TABLE)
      .multiInsert(
        [7, 8].map((tenantId) => ({
          tenant_id: tenantId,
          secret: new EncryptionService(OLD_KEY).encrypt(`secret-${tenantId}`, buildAad(tenantId)),
        }))
      )
    const userId = await createUserWithStoredSecret('core@example.com', legacyEncrypt('MFASECRET'))
    installExtension(async () => [extensionColumn(TABLE)])

    const command = await runRotation()
    command.assertSucceeded()

    restartWithMasterKey(NEW_KEY)
    const rows = await db.connection('postgres_admin').from(TABLE).orderBy('tenant_id')
    assert.deepEqual(
      rows.map((row) => encryptionService.decrypt(row.secret, buildAad(row.tenant_id))),
      ['secret-7', 'secret-8']
    )
    assert.throws(() => encryptionService.decrypt(rows[0].secret, buildAad(8)))
    const user = await User.findOrFail(userId)
    assert.equal(user.mfaSecret, 'MFASECRET')
  })

  test('skips a registered column whose table is not present', async ({ assert }) => {
    const userId = await createUserWithStoredSecret('core@example.com', legacyEncrypt('MFASECRET'))
    installExtension(async () => [extensionColumn('test_missing_table')])

    const command = await runRotation()
    command.assertSucceeded()

    restartWithMasterKey(NEW_KEY)
    const user = await User.findOrFail(userId)
    assert.equal(user.mfaSecret, 'MFASECRET')
  })

  test('changes nothing when an installed module fails to load', async ({ assert }) => {
    const stored = legacyEncrypt('MFASECRET')
    const userId = await createUserWithStoredSecret('core@example.com', stored)
    installExtension(() => Promise.reject(new Error('broken module')))

    // exec() reports the error of a command and sets its exit code; it does not throw
    const command = await runRotation()

    command.assertExitCode(1)
    assert.equal(command.error?.message, 'broken module')
    assert.equal(await storedMfaSecret(userId), stored)
  })
})

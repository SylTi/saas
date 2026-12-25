import { test } from '@japa/runner'
import sinon from 'sinon'
import request from 'supertest'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import User from '#models/user'
import Tenant from '#models/tenant'
import TenantInvitation from '#models/tenant_invitation'
import TenantMembership from '#models/tenant_membership'
import { getDatabaseRole } from '#services/database_role_service'
import { systemOps } from '#services/system_operation_service'
import { tenantQuotaService } from '#services/tenant_quota_service'
import { setRlsContext, setSystemRlsContext } from '#utils/rls_context'
import { DateTime } from 'luxon'
import { truncateAllTables } from '../bootstrap.js'

const BASE_URL = `http://${process.env.HOST}:${process.env.PORT}`

/** Created by infra/postgres/init-test-db.sql, granted by app.grant_runtime_role() */
const RUNTIME_ROLE = 'app_user'

function uniqueId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 8)
}

async function createUser(role: 'admin' | 'user' = 'user'): Promise<User> {
  return User.create({
    email: `${role}-${uniqueId()}@example.com`,
    password: 'password123',
    role,
    emailVerified: true,
    mfaEnabled: false,
  })
}

async function createTenant(owner: User): Promise<Tenant> {
  return systemOps.withSystemContext(async (trx) => {
    const tenant = await Tenant.create(
      { name: 'Tenant', slug: `tenant-${uniqueId()}`, ownerId: owner.id, type: 'team' },
      { client: trx }
    )
    await TenantMembership.create(
      { userId: owner.id, tenantId: tenant.id, role: 'owner' },
      { client: trx }
    )
    return tenant
  })
}

async function login(user: User): Promise<string[]> {
  const response = await request(BASE_URL)
    .post('/api/v1/auth/login')
    .send({ email: user.email, password: 'password123' })
    .set('Accept', 'application/json')
    .expect(200)

  const cookies = response.headers['set-cookie']
  return Array.isArray(cookies) ? cookies : []
}

/**
 * Run queries as the restricted role, whatever role the tests connect as. Rolled back.
 */
async function asRuntimeRole<T>(
  callback: (trx: TransactionClientContract) => Promise<T>
): Promise<T> {
  const trx = await db.connection('postgres_admin').transaction()
  try {
    await trx.rawQuery(`SET LOCAL ROLE ${RUNTIME_ROLE}`)
    return await callback(trx)
  } finally {
    await trx.rollback()
  }
}

async function setUserContext(trx: TransactionClientContract, userId: number): Promise<void> {
  await trx.rawQuery("SELECT set_config('app.user_id', ?, true)", [String(userId)])
}

const RLS_VIOLATION = /violates row-level security policy/

test.group('RLS enforcement under the runtime role', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  test('the runtime role is subject to RLS and owns no table', async ({ assert }) => {
    const role = await asRuntimeRole((trx) => getDatabaseRole(trx))

    assert.deepEqual(role, { name: RUNTIME_ROLE, bypassesRls: false, ownsTables: false })
  })

  test('a query without a tenant filter only returns the current tenant', async ({ assert }) => {
    const tenantA = await createTenant(await createUser())
    const tenantB = await createTenant(await createUser())

    const visible = await asRuntimeRole(async (trx) => {
      await setRlsContext(trx, tenantA.id, tenantA.ownerId!)
      return trx.from('tenant_memberships').select('tenant_id')
    })
    const withoutContext = await asRuntimeRole((trx) => trx.from('tenant_memberships').select('id'))
    const withSystemContext = await asRuntimeRole(async (trx) => {
      await setSystemRlsContext(trx)
      return trx.from('tenant_memberships').select('tenant_id').orderBy('tenant_id')
    })

    assert.deepEqual(visible, [{ tenant_id: tenantA.id }])
    assert.lengthOf(withoutContext, 0)
    assert.deepEqual(withSystemContext, [{ tenant_id: tenantA.id }, { tenant_id: tenantB.id }])
  })

  test('a user can read their own membership but not write one', async ({ assert }) => {
    const owner = await createUser()
    const tenant = await createTenant(owner)
    const otherTenant = await createTenant(await createUser())

    const { own, updated } = await asRuntimeRole(async (trx) => {
      await setUserContext(trx, owner.id)
      return {
        own: await trx.from('tenant_memberships').select('tenant_id'),
        updated: await trx
          .from('tenant_memberships')
          .where('user_id', owner.id)
          .update({ role: 'admin' }),
      }
    })
    assert.deepEqual(own, [{ tenant_id: tenant.id }])
    assert.equal(Number(updated), 0)

    await assert.rejects(
      () =>
        asRuntimeRole(async (trx) => {
          await setUserContext(trx, owner.id)
          await trx.table('tenant_memberships').insert({
            user_id: owner.id,
            tenant_id: otherTenant.id,
            role: 'owner',
            created_at: new Date(),
          })
        }),
      RLS_VIOLATION
    )
  })

  test('an invitee can decline their invitation but not change it otherwise', async ({
    assert,
  }) => {
    const owner = await createUser()
    const invitee = await createUser()
    const tenant = await createTenant(owner)
    await systemOps.withTenantContext(tenant.id, (trx) =>
      TenantInvitation.create(
        {
          tenantId: tenant.id,
          email: invitee.email,
          role: 'member',
          token: uniqueId(),
          status: 'pending',
          invitedById: owner.id,
          expiresAt: DateTime.now().plus({ days: 7 }),
        },
        { client: trx }
      )
    )

    const declined = await asRuntimeRole(async (trx) => {
      await setUserContext(trx, invitee.id)
      return trx.from('tenant_invitations').update({ status: 'declined' })
    })
    assert.equal(Number(declined), 1)

    await assert.rejects(
      () =>
        asRuntimeRole(async (trx) => {
          await setUserContext(trx, invitee.id)
          await trx.from('tenant_invitations').update({ role: 'admin' })
        }),
      RLS_VIOLATION
    )
  })

  test('the runtime role cannot truncate tables or call the RLS helper', async ({ assert }) => {
    await assert.rejects(
      () => asRuntimeRole((trx) => trx.rawQuery('TRUNCATE TABLE tenant_memberships')),
      /permission denied/
    )
    await assert.rejects(
      () => asRuntimeRole((trx) => trx.rawQuery("SELECT app.apply_tenant_rls('users'::regclass)")),
      /permission denied/
    )
  })

  test('the owner cannot set up a role that bypasses RLS as the runtime role', async ({
    assert,
  }) => {
    await assert.rejects(
      () => db.connection('postgres_admin').rawQuery("SELECT app.grant_runtime_role('postgres')"),
      /bypasses row level security/
    )
  })

  test('public lookup functions keep the RLS context of the caller', async ({ assert }) => {
    const owner = await createUser()
    const tenant = await createTenant(owner)

    const userId = await asRuntimeRole(async (trx) => {
      await setUserContext(trx, owner.id)
      await trx.rawQuery('SELECT * FROM app_get_tenant_public(?)', [tenant.id])
      await trx.rawQuery('SELECT * FROM app_get_invitation_by_token(?)', ['unknown'])
      const result = await trx.rawQuery("SELECT current_setting('app.user_id', true) AS user_id")
      return result.rows[0].user_id
    })

    assert.equal(userId, String(owner.id))
  })
})

test.group('Request transactions', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.setup(async () => {
    await truncateAllTables()
  })
  group.each.teardown(() => sandbox.restore())

  test('a handler that throws after a write leaves nothing behind', async ({ assert }) => {
    const admin = await createUser('admin')
    const tenant = await createTenant(await createUser())
    const cookies = await login(admin)

    // Fault injection: the handler saves the tenant, then computes its limits
    sandbox.stub(tenantQuotaService, 'getEffectiveLimits').rejects(new Error('Injected failure'))
    await request(BASE_URL)
      .put(`/api/v1/admin/tenants/${tenant.id}/quotas`)
      .set('Cookie', cookies)
      .set('Accept', 'application/json')
      .send({ maxMembers: 77 })
      .expect(500)
    sandbox.restore()

    const row = await db
      .connection('postgres_admin')
      .from('tenants')
      .where('id', tenant.id)
      .firstOrFail()
    assert.isNull(row.max_members)
  })

  test('more parallel requests than pooled connections all complete', async ({ assert }) => {
    const user = await createUser()
    const tenant = await createTenant(user)
    user.currentTenantId = tenant.id
    await user.save()
    const cookies = await login(user)

    // The pool holds 10 connections; each of these requests also runs a system operation
    const responses = await Promise.all(
      Array.from({ length: 25 }, () =>
        request(BASE_URL)
          .get('/api/v1/dashboard/stats')
          .set('Cookie', cookies)
          .set('Accept', 'application/json')
      )
    )

    assert.deepEqual([...new Set(responses.map((response) => response.status))], [200])
  })

  test('a system operation inside a transaction restores its RLS context', async ({ assert }) => {
    const contexts = await systemOps.withTenantContext(
      5,
      async (trx) => {
        const read = async (): Promise<unknown> => {
          const result = await trx.rawQuery(
            "SELECT current_setting('app.user_id', true) AS user_id, current_setting('app.tenant_id', true) AS tenant_id"
          )
          return result.rows[0]
        }
        await systemOps.withSystemContext(async () => {})
        const afterSuccess = await read()
        await systemOps
          .withSystemContext(async () => {
            throw new Error('Injected failure')
          })
          .catch(() => {})
        return [afterSuccess, await read()]
      },
      9
    )

    assert.deepEqual(contexts, [
      { user_id: '9', tenant_id: '5' },
      { user_id: '9', tenant_id: '5' },
    ])
  })
})

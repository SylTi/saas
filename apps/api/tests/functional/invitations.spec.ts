import { test } from '@japa/runner'
import request from 'supertest'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { hookRegistry } from '@saas/plugins-core'
import AuthController from '#controllers/auth_controller'
import TenantsController from '#controllers/tenants_controller'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import Tenant from '#models/tenant'
import TenantInvitation from '#models/tenant_invitation'
import TenantMembership from '#models/tenant_membership'
import User from '#models/user'
import { systemOps } from '#services/system_operation_service'
import { truncateAllTables } from '../bootstrap.js'

const BASE_URL = `http://${process.env.HOST}:${process.env.PORT}`
const PASSWORD = 'password123'

/** Created by infra/postgres/init-test-db.sql, granted by app.grant_runtime_role() */
const RUNTIME_ROLE = 'app_user'

function uniqueId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 8)
}

async function createUser(email = `${uniqueId()}@example.com`): Promise<User> {
  return User.create({
    email,
    password: PASSWORD,
    role: 'user',
    emailVerified: true,
    mfaEnabled: false,
  })
}

async function login(user: User): Promise<string[]> {
  const response = await request(BASE_URL)
    .post('/api/v1/auth/login')
    .send({ email: user.email, password: PASSWORD })
    .expect(200)

  const cookies = response.headers['set-cookie']
  return Array.isArray(cookies) ? cookies : []
}

/** A paid tenant whose only member is its owner */
async function createTenant(maxMembers: number | null = null): Promise<Tenant> {
  const owner = await createUser()
  const tenant = await Tenant.create({
    name: 'Team',
    slug: `team-${uniqueId()}`,
    type: 'team',
    ownerId: owner.id,
    maxMembers,
  })
  await TenantMembership.create({ userId: owner.id, tenantId: tenant.id, role: 'owner' })
  const tier = await SubscriptionTier.findBySlugOrFail('tier1')
  await Subscription.createForTenant(tenant.id, tier.id)
  owner.currentTenantId = tenant.id
  await owner.save()
  return tenant
}

async function invite(
  tenant: Tenant,
  email: string,
  values: Partial<Pick<TenantInvitation, 'status' | 'expiresAt'>> = {}
): Promise<{ invitation: TenantInvitation; token: string }> {
  const token = TenantInvitation.generateToken()
  const invitation = await TenantInvitation.create({
    tenantId: tenant.id,
    invitedById: tenant.ownerId!,
    email,
    token: TenantInvitation.hashToken(token),
    status: 'pending',
    role: 'viewer',
    expiresAt: DateTime.now().plus({ days: 1 }),
    ...values,
  })
  return { invitation, token }
}

async function post(path: string, cookies: string[]): Promise<request.Response> {
  return request(BASE_URL).post(`/api/v1${path}`).set('Cookie', cookies)
}

async function register(email: string, invitationToken: string): Promise<request.Response> {
  return request(BASE_URL)
    .post('/api/v1/auth/register')
    .send({ email, password: PASSWORD, invitationToken })
}

async function countMembers(tenant: Tenant): Promise<number> {
  const memberships = await TenantMembership.query().where('tenantId', tenant.id)
  return memberships.length
}

test.group('Invitation tokens', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  test('the link opens the invitation, the stored hash does not', async ({ assert }) => {
    const { invitation, token } = await invite(await createTenant(), 'invitee@example.com')

    const response = await request(BASE_URL).get(`/api/v1/invitations/${token}`).expect(200)
    assert.equal(response.body.data.id, invitation.id)
    assert.notProperty(response.body.data, 'token')

    await request(BASE_URL).get(`/api/v1/invitations/${invitation.token}`).expect(404)
  })

  test('the stored hash can neither accept, decline nor register', async ({ assert }) => {
    const tenant = await createTenant()
    const invitee = await createUser()
    const cookies = await login(invitee)
    const { invitation } = await invite(tenant, invitee.email)
    const { invitation: forNewUser } = await invite(tenant, 'new@example.com')

    const accept = await post(`/invitations/${invitation.token}/accept`, cookies)
    const decline = await post(`/invitations/${invitation.token}/decline`, cookies)
    const registration = await register('new@example.com', forNewUser.token)

    assert.deepEqual([accept.status, decline.status, registration.status], [404, 404, 400])
    assert.equal(await countMembers(tenant), 1)
  })
})

test.group('Accepting an invitation', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })
  group.each.teardown(() => sinon.restore())

  test('joins the tenant with the invited role', async ({ assert }) => {
    const tenant = await createTenant()
    const invitee = await createUser()
    const { invitation, token } = await invite(tenant, invitee.email)
    const doAction = sinon.spy(hookRegistry, 'doAction')

    const response = await post(`/invitations/${token}/accept`, await login(invitee))

    assert.equal(response.status, 200)
    assert.deepEqual(response.body.data, {
      tenantId: tenant.id,
      tenantName: tenant.name,
      role: 'viewer',
    })
    const membership = await TenantMembership.findByOrFail('userId', invitee.id)
    assert.equal(membership.tenantId, tenant.id)
    assert.equal(membership.role, 'viewer')
    await invitee.refresh()
    assert.equal(invitee.currentTenantId, tenant.id)
    await invitation.refresh()
    assert.equal(invitation.status, 'accepted')
    assert.isTrue(
      doAction.calledWith('team:member_added', {
        tenantId: tenant.id,
        userId: invitee.id,
        role: 'viewer',
      })
    )
  })

  test('is refused for another email, an expired or a used invitation', async ({ assert }) => {
    const tenant = await createTenant()
    const invitee = await createUser()
    const cookies = await login(invitee)
    const other = await invite(tenant, 'someone-else@example.com')
    const expired = await invite(tenant, invitee.email, {
      expiresAt: DateTime.now().minus({ days: 1 }),
    })
    const declined = await invite(tenant, invitee.email, { status: 'declined' })

    const responses = [
      await post(`/invitations/${other.token}/accept`, cookies),
      await post(`/invitations/${expired.token}/accept`, cookies),
      await post(`/invitations/${declined.token}/accept`, cookies),
    ]

    assert.deepEqual(
      responses.map(({ status, body }) => [status, body.error, body.message]),
      [
        [403, 'Forbidden', 'This invitation was sent to a different email address'],
        [400, 'InvalidInvitation', 'This invitation has expired'],
        [400, 'InvalidInvitation', 'This invitation has been declined'],
      ]
    )
    assert.equal(await countMembers(tenant), 1)
  })

  test('is refused when the tenant is full, and stays pending', async ({ assert }) => {
    const tenant = await createTenant(1)
    const invitee = await createUser()
    const { invitation, token } = await invite(tenant, invitee.email)

    const response = await post(`/invitations/${token}/accept`, await login(invitee))

    assert.equal(response.status, 400)
    assert.equal(response.body.error, 'LimitReached')
    await invitation.refresh()
    assert.equal(invitation.status, 'pending')
  })

  test('succeeds once when sent twice at the same time', async ({ assert }) => {
    const tenant = await createTenant()
    const invitee = await createUser()
    const { token } = await invite(tenant, invitee.email)
    const cookies = await login(invitee)

    const responses = await Promise.all([
      post(`/invitations/${token}/accept`, cookies),
      post(`/invitations/${token}/accept`, cookies),
    ])

    assert.sameMembers(
      responses.map(({ status }) => status),
      [200, 400]
    )
    assert.equal(await countMembers(tenant), 2)
  })

  test('is refused when the invitation is cancelled in the meantime', async ({ assert }) => {
    const tenant = await createTenant()
    const invitee = await createUser()
    const { invitation, token } = await invite(tenant, invitee.email)
    const cookies = await login(invitee)

    // Hold the row the way a cancellation does until the acceptance waits for it
    const cancellation = await db.connection('postgres_admin').transaction()
    let accepting: Promise<request.Response>
    try {
      await cancellation.from('tenant_invitations').where('id', invitation.id).delete()
      accepting = post(`/invitations/${token}/accept`, cookies)
      await waitForBlockedQuery()
    } finally {
      await cancellation.commit()
    }
    const response = await accepting

    assert.equal(response.status, 404)
    assert.equal(await countMembers(tenant), 1)
  })

  test('cannot be cancelled once it is accepted', async ({ assert }) => {
    const tenant = await createTenant()
    const owner = await User.findOrFail(tenant.ownerId)
    const invitee = await createUser()
    const { invitation, token } = await invite(tenant, invitee.email)
    const [ownerCookies, inviteeCookies] = [await login(owner), await login(invitee)]

    const [accept, cancel] = await Promise.all([
      post(`/invitations/${token}/accept`, inviteeCookies),
      request(BASE_URL)
        .delete(`/api/v1/tenants/${tenant.id}/invitations/${invitation.id}`)
        .set('Cookie', ownerCookies),
    ])

    // Whichever came first, only one of them took effect
    assert.includeDeepMembers(
      [
        [200, 404],
        [404, 200],
      ],
      [[accept.status, cancel.status]]
    )
    assert.equal(await countMembers(tenant), accept.status === 200 ? 2 : 1)
  })
})

/** Wait until some query of this database waits for a lock */
async function waitForBlockedQuery(): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const result = await db
      .connection('postgres_admin')
      .rawQuery(
        "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
      )
    if (result.rows.length > 0) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('No query is waiting for a lock')
}

test.group('Declining an invitation', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  test('works once, and only for the invited person', async ({ assert }) => {
    const tenant = await createTenant()
    const invitee = await createUser()
    const { invitation, token } = await invite(tenant, invitee.email)
    const cookies = await login(invitee)

    const stranger = await post(`/invitations/${token}/decline`, await login(await createUser()))
    const first = await post(`/invitations/${token}/decline`, cookies)
    const second = await post(`/invitations/${token}/decline`, cookies)

    assert.deepEqual([stranger.status, first.status, second.status], [403, 200, 400])
    await invitation.refresh()
    assert.equal(invitation.status, 'declined')
  })
})

test.group('Registering with an invitation', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })
  group.each.teardown(() => sinon.restore())

  test('joins the tenant and announces the new member', async ({ assert }) => {
    const tenant = await createTenant()
    const { invitation, token } = await invite(tenant, 'new@example.com')
    const doAction = sinon.spy(hookRegistry, 'doAction')

    const response = await register('new@example.com', token)

    assert.equal(response.status, 201)
    assert.deepEqual(response.body.data.joinedTenant, {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      role: 'viewer',
    })
    const user = await User.findByOrFail('email', 'new@example.com')
    assert.equal(user.currentTenantId, tenant.id)
    const memberships = await TenantMembership.query().where('userId', user.id)
    assert.sameMembers(
      memberships.map(({ role }) => role),
      ['owner', 'viewer']
    )
    await invitation.refresh()
    assert.equal(invitation.status, 'accepted')
    assert.isTrue(
      doAction.calledWith('team:member_added', {
        tenantId: tenant.id,
        userId: user.id,
        role: 'viewer',
      })
    )
  })

  test('creates no account when the invitation cannot be used', async ({ assert }) => {
    const tenant = await createTenant()
    const { token } = await invite(tenant, 'invited@example.com')
    const { token: declined } = await invite(tenant, 'new@example.com', { status: 'declined' })

    const responses = [
      await register('new@example.com', 'unknown'),
      await register('new@example.com', token),
      await register('new@example.com', declined),
    ]

    assert.deepEqual(
      responses.map(({ status, body }) => [status, body.error, body.message]),
      [
        [400, 'InvalidInvitation', 'Invalid invitation token'],
        [400, 'EmailMismatch', 'Your email does not match the invitation email'],
        [400, 'InvalidInvitation', 'This invitation has been declined'],
      ]
    )
    assert.isNull(await User.findBy('email', 'new@example.com'))
  })

  test('simultaneous registrations do not exceed the member limit', async ({ assert }) => {
    const tenant = await createTenant(2)
    const first = await invite(tenant, 'first@example.com')
    const second = await invite(tenant, 'second@example.com')

    const responses = await Promise.all([
      register('first@example.com', first.token),
      register('second@example.com', second.token),
    ])

    assert.sameMembers(
      responses.map(({ status }) => status),
      [201, 400]
    )
    assert.equal(await countMembers(tenant), 2)
    const accounts = await User.query().whereIn('email', [
      'first@example.com',
      'second@example.com',
    ])
    assert.lengthOf(accounts, 1)
  })
})

/**
 * Call a handler as a signed-in user while the database role is subject to RLS, whatever
 * role the tests connect as. Models and system operations join the transaction opened here.
 */
async function callAsRuntimeRole(
  user: User,
  params: Record<string, unknown>,
  handler: (ctx: never) => Promise<void>
): Promise<Record<string, unknown>> {
  const send = sinon.stub()
  const ctx = {
    auth: { user },
    params,
    request: { ip: () => '127.0.0.1', header: () => undefined },
    response: { json: send, ok: send },
  }

  await systemOps.withTenantContext(
    0,
    async (trx: TransactionClientContract) => {
      await trx.rawQuery(`SET LOCAL ROLE ${RUNTIME_ROLE}`)
      await handler(ctx as never)
    },
    user.id
  )
  return send.firstCall.args[0].data
}

test.group('Tenant handlers under a role subject to RLS', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  test('show and getQuotas see every member and the paid limits', async ({ assert }) => {
    const tenant = await createTenant()
    const owner = await User.findOrFail(tenant.ownerId)
    const member = await createUser()
    await TenantMembership.create({ userId: member.id, tenantId: tenant.id, role: 'member' })
    const tier = await SubscriptionTier.findBySlugOrFail('tier1')
    const controller = new TenantsController()

    const details = await callAsRuntimeRole(owner, { id: String(tenant.id) }, (ctx) =>
      controller.show(ctx)
    )
    const usage = await callAsRuntimeRole(owner, { id: String(tenant.id) }, (ctx) =>
      controller.getQuotas(ctx)
    )

    assert.lengthOf(details.members as unknown[], 2)
    const { members } = usage.quotas as { members: { limit: number | null; used: number } }
    assert.equal(members.limit, tier.maxTeamMembers)
    assert.equal(members.used, 2)
    assert.deepEqual(details.quotas, usage.quotas)
  })

  test('an invitee who is not a member yet can accept', async ({ assert }) => {
    const tenant = await createTenant()
    const invitee = await createUser()
    const { token } = await invite(tenant, invitee.email)

    const data = await callAsRuntimeRole(invitee, { token }, (ctx) =>
      new TenantsController().acceptInvitation(ctx)
    )

    assert.deepEqual(data, { tenantId: tenant.id, tenantName: 'Team', role: 'viewer' })
    assert.equal(await countMembers(tenant), 2)
  })

  test('only the owner can delete, and others learn why', async ({ assert }) => {
    const tenant = await createTenant()
    const stranger = await createUser()
    const forbidden = sinon.stub()
    const notFound = sinon.stub()

    for (const id of [tenant.id, 999999]) {
      await systemOps.withTenantContext(
        0,
        async (trx: TransactionClientContract) => {
          await trx.rawQuery(`SET LOCAL ROLE ${RUNTIME_ROLE}`)
          await new TenantsController().destroy({
            auth: { user: stranger },
            params: { id: String(id) },
            request: { ip: () => '127.0.0.1', header: () => undefined },
            response: { forbidden, notFound },
          } as never)
        },
        stranger.id
      )
    }

    assert.isTrue(forbidden.calledOnce)
    assert.isTrue(notFound.calledOnce)
    assert.isNotNull(await Tenant.find(tenant.id))
  })

  test('the signed-in user gets their current tenant', async ({ assert }) => {
    const tenant = await createTenant()
    const owner = await User.findOrFail(tenant.ownerId)

    const data = await callAsRuntimeRole(owner, {}, (ctx) => new AuthController().me(ctx))

    assert.equal((data.currentTenant as { id: number } | null)?.id, tenant.id)
  })
})

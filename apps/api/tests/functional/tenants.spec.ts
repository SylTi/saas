import { test } from '@japa/runner'
import request from 'supertest'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import AuthToken from '#models/auth_token'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import TenantInvitation from '#models/tenant_invitation'
import PaymentService from '#services/payment_service'
import User from '#models/user'
import Tenant from '#models/tenant'
import TenantMembership from '#models/tenant_membership'
import { truncateAllTables } from '../bootstrap.js'

const BASE_URL = `http://${process.env.HOST}:${process.env.PORT}`

function uniqueId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 8)
}

async function createUser(email: string, password = 'password123'): Promise<User> {
  return User.create({
    email,
    password,
    role: 'user',
    emailVerified: true,
    mfaEnabled: false,
  })
}

async function loginAndGetCookie(email: string, password: string): Promise<string[]> {
  const response = await request(BASE_URL)
    .post('/api/v1/auth/login')
    .send({ email, password })
    .set('Accept', 'application/json')

  if (response.status !== 200) {
    throw new Error(`Login failed: ${response.status}`)
  }

  const cookies = response.headers['set-cookie']
  return Array.isArray(cookies) ? cookies : []
}

test.group('Tenants API', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  test('tenants list requires authentication', async () => {
    await request(BASE_URL).get('/api/v1/tenants').expect(401)
  })

  test('an id that is not a number is not found', async () => {
    await request(BASE_URL).get('/api/v1/tenants/abc').expect(404)
    await request(BASE_URL).delete('/api/v1/tenants/1/members/abc').expect(404)
  })

  test('create tenant creates a new team for owner', async ({ assert }) => {
    const id = uniqueId()
    const email = `owner-${id}@example.com`
    const owner = await createUser(email)
    const cookies = await loginAndGetCookie(email, 'password123')

    const response = await request(BASE_URL)
      .post('/api/v1/tenants')
      .set('Cookie', cookies)
      .send({ name: 'My Team' })
      .expect(201)

    assert.equal(response.body.data.name, 'My Team')
    assert.equal(response.body.data.ownerId, owner.id)
  })

  test('list tenants returns teams where user is a member', async ({ assert }) => {
    const id = uniqueId()
    const owner = await createUser(`owner-list-${id}@example.com`)
    const tenant = await Tenant.create({
      name: 'Team One',
      slug: `team-one-${id}`,
      ownerId: owner.id,
    })

    await TenantMembership.create({
      userId: owner.id,
      tenantId: tenant.id,
      role: 'owner',
    })

    const cookies = await loginAndGetCookie(owner.email, 'password123')

    const response = await request(BASE_URL)
      .get('/api/v1/tenants')
      .set('Cookie', cookies)
      .expect(200)

    assert.isAtLeast(response.body.data.length, 1)
    assert.isTrue(response.body.data.some((t: { id: number }) => t.id === tenant.id))
  })

  test('tenant details endpoint denies non-member', async () => {
    const id = uniqueId()
    const owner = await createUser(`owner-private-${id}@example.com`)
    const outsider = await createUser(`outsider-${id}@example.com`)

    const tenant = await Tenant.create({
      name: 'Private Team',
      slug: `private-${id}`,
      ownerId: owner.id,
    })

    await TenantMembership.create({ userId: owner.id, tenantId: tenant.id, role: 'owner' })

    const cookies = await loginAndGetCookie(outsider.email, 'password123')

    await request(BASE_URL).get(`/api/v1/tenants/${tenant.id}`).set('Cookie', cookies).expect(403)
  })

  test('owner can update tenant name', async ({ assert }) => {
    const id = uniqueId()
    const owner = await createUser(`owner-update-${id}@example.com`)
    const tenant = await Tenant.create({
      name: 'Old Name',
      slug: `old-name-${id}`,
      ownerId: owner.id,
    })

    await TenantMembership.create({ userId: owner.id, tenantId: tenant.id, role: 'owner' })

    const cookies = await loginAndGetCookie(owner.email, 'password123')

    const response = await request(BASE_URL)
      .put(`/api/v1/tenants/${tenant.id}`)
      .set('Cookie', cookies)
      .send({ name: 'New Name' })
      .expect(200)

    assert.equal(response.body.data.name, 'New Name')
  })

  test('member cannot delete tenant', async () => {
    const id = uniqueId()
    const owner = await createUser(`owner-delete-${id}@example.com`)
    const member = await createUser(`member-delete-${id}@example.com`)

    const tenant = await Tenant.create({
      name: 'Delete Team',
      slug: `delete-team-${id}`,
      ownerId: owner.id,
    })

    await TenantMembership.create({ userId: owner.id, tenantId: tenant.id, role: 'owner' })
    await TenantMembership.create({ userId: member.id, tenantId: tenant.id, role: 'member' })

    const cookies = await loginAndGetCookie(member.email, 'password123')

    await request(BASE_URL)
      .delete(`/api/v1/tenants/${tenant.id}`)
      .set('Cookie', cookies)
      .expect(403)
  })
})

/**
 * A team with an owner and one member.
 */
async function createTeam(): Promise<{ owner: User; member: User; tenant: Tenant }> {
  const id = uniqueId()
  const owner = await createUser(`owner-${id}@example.com`)
  const member = await createUser(`member-${id}@example.com`)
  const tenant = await Tenant.create({ name: 'Team', slug: `team-${id}`, ownerId: owner.id })
  await TenantMembership.create({ userId: owner.id, tenantId: tenant.id, role: 'owner' })
  await TenantMembership.create({ userId: member.id, tenantId: tenant.id, role: 'member' })
  member.currentTenantId = tenant.id
  await member.save()
  return { owner, member, tenant }
}

async function subscribe(tenant: Tenant, providerSubscriptionId?: string): Promise<void> {
  const tier = await SubscriptionTier.findBySlugOrFail('tier1')
  if (providerSubscriptionId) {
    await Subscription.createWithProvider(tenant.id, tier.id, 'stripe', providerSubscriptionId)
  } else {
    await Subscription.createForTenant(tenant.id, tier.id)
  }
}

async function createToken(tenant: Tenant, user: User): Promise<void> {
  await AuthToken.create({
    tenantId: tenant.id,
    userId: user.id,
    pluginId: 'example-app',
    kind: 'integration',
    name: 'Token',
    tokenHash: uniqueId(),
    scopes: ['read'],
  })
}

async function createInvitation(
  tenant: Tenant,
  invitedBy: User,
  email: string,
  expiresAt: DateTime
): Promise<{ invitation: TenantInvitation; token: string }> {
  const token = TenantInvitation.generateToken()
  const invitation = await TenantInvitation.create({
    tenantId: tenant.id,
    invitedById: invitedBy.id,
    email,
    token: TenantInvitation.hashToken(token),
    status: 'pending',
    role: 'member',
    expiresAt,
  })
  return { invitation, token }
}

test.group('Tenants API - leaving a tenant', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  test('removing a member deletes only the tokens they issued for that tenant', async ({
    assert,
  }) => {
    const { owner, member, tenant } = await createTeam()
    const { tenant: otherTenant } = await createTeam()
    await createToken(tenant, member)
    await createToken(tenant, owner)
    await createToken(otherTenant, member)
    const cookies = await loginAndGetCookie(owner.email, 'password123')

    await request(BASE_URL)
      .delete(`/api/v1/tenants/${tenant.id}/members/${member.id}`)
      .set('Cookie', cookies)
      .expect(200)

    const tokens = await AuthToken.query().orderBy('tenantId')
    assert.sameDeepMembers(
      tokens.map(({ tenantId, userId }) => ({ tenantId, userId })),
      [
        { tenantId: tenant.id, userId: owner.id },
        { tenantId: otherTenant.id, userId: member.id },
      ]
    )
  })

  test('leaving deletes the tokens of the member and clears the current tenant', async ({
    assert,
  }) => {
    const { member, tenant } = await createTeam()
    await createToken(tenant, member)
    const cookies = await loginAndGetCookie(member.email, 'password123')

    await request(BASE_URL)
      .post(`/api/v1/tenants/${tenant.id}/leave`)
      .set('Cookie', cookies)
      .expect(200)

    assert.lengthOf(await AuthToken.all(), 0)
    assert.isNull(await TenantMembership.findBy('userId', member.id))
    await member.refresh()
    assert.isNull(member.currentTenantId)
  })

  test('switching returns the tenant id as a number', async ({ assert }) => {
    const { owner, tenant } = await createTeam()
    const cookies = await loginAndGetCookie(owner.email, 'password123')

    const response = await request(BASE_URL)
      .post(`/api/v1/tenants/${tenant.id}/switch`)
      .set('Cookie', cookies)
      .expect(200)

    assert.strictEqual(response.body.data.currentTenantId, tenant.id)
  })
})

test.group('Tenants API - deleting a paid tenant', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })
  group.each.teardown(() => sinon.restore())

  test('cancels the provider subscription, then deletes the tenant', async ({ assert }) => {
    const { owner, member, tenant } = await createTeam()
    await subscribe(tenant, 'sub_paid')
    const cancelSubscription = sinon.stub().resolves()
    sinon
      .stub(PaymentService, 'create')
      .resolves({ cancelSubscription } as unknown as PaymentService)
    const cookies = await loginAndGetCookie(owner.email, 'password123')

    await request(BASE_URL)
      .delete(`/api/v1/tenants/${tenant.id}`)
      .set('Cookie', cookies)
      .expect(200)

    assert.isTrue(cancelSubscription.calledOnce)
    assert.equal(cancelSubscription.firstCall.args[0].providerSubscriptionId, 'sub_paid')
    assert.isNull(await Tenant.find(tenant.id))
    await member.refresh()
    assert.isNull(member.currentTenantId)
  })

  test('cancels a paused subscription too, which the provider could bill again', async ({
    assert,
  }) => {
    const { owner, tenant } = await createTeam()
    await subscribe(tenant, 'sub_paused')
    const subscription = await Subscription.findByOrFail('providerSubscriptionId', 'sub_paused')
    await subscription.merge({ status: 'cancelled', pauseAtPeriodEnd: true }).save()
    const cancelSubscription = sinon.stub().resolves()
    sinon
      .stub(PaymentService, 'create')
      .resolves({ cancelSubscription } as unknown as PaymentService)
    const cookies = await loginAndGetCookie(owner.email, 'password123')

    await request(BASE_URL)
      .delete(`/api/v1/tenants/${tenant.id}`)
      .set('Cookie', cookies)
      .expect(200)

    assert.deepEqual(
      cancelSubscription.args.map(([row]) => row.providerSubscriptionId),
      ['sub_paused']
    )
    assert.isNull(await Tenant.find(tenant.id))
  })

  test('keeps the tenant when the provider cannot cancel', async ({ assert }) => {
    const { owner, member, tenant } = await createTeam()
    await subscribe(tenant, 'sub_paid')
    sinon.stub(PaymentService, 'create').resolves({
      cancelSubscription: sinon.stub().rejects(new Error('provider unavailable')),
    } as unknown as PaymentService)
    const cookies = await loginAndGetCookie(owner.email, 'password123')

    const response = await request(BASE_URL)
      .delete(`/api/v1/tenants/${tenant.id}`)
      .set('Cookie', cookies)
      .expect(409)

    assert.equal(response.body.error, 'SubscriptionCancellationFailed')
    assert.equal(
      response.body.message,
      'A subscription could not be cancelled at the payment provider, so the tenant was not deleted. Try again, or cancel it in the billing portal first.'
    )
    assert.isNotNull(await Tenant.find(tenant.id))
    await member.refresh()
    assert.equal(member.currentTenantId, tenant.id)
  })
})

test.group('Tenants API - invitations', (group) => {
  group.each.setup(async () => {
    await truncateAllTables()
  })

  test('an expired invitation does not block a new one or use up quota', async ({ assert }) => {
    const { owner, tenant } = await createTeam()
    await subscribe(tenant)
    tenant.quotaOverrides = { maxPendingInvitations: 1 }
    await tenant.save()
    const email = 'invitee@example.com'
    await createInvitation(tenant, owner, email, DateTime.now().minus({ days: 1 }))
    const cookies = await loginAndGetCookie(owner.email, 'password123')

    const response = await request(BASE_URL)
      .post(`/api/v1/tenants/${tenant.id}/invitations`)
      .set('Cookie', cookies)
      .send({ email, role: 'member' })
      .expect(201)

    const link = new URL(response.body.data.invitationLink)
    assert.equal(link.pathname, '/tenant/invite')
    const invitation = await TenantInvitation.findOrFail(response.body.data.id)
    const token = link.searchParams.get('token')!
    assert.notEqual(invitation.token, token)
    assert.equal(invitation.token, TenantInvitation.hashToken(token))

    // The new invitation is still valid, so it does count
    await request(BASE_URL)
      .post(`/api/v1/tenants/${tenant.id}/invitations`)
      .set('Cookie', cookies)
      .send({ email: 'second@example.com', role: 'member' })
      .expect(400)
  })

  test('an invitation reaches every spelling of the invited mailbox', async ({ assert }) => {
    const { owner, tenant } = await createTeam()
    await subscribe(tenant)
    // Accounts created through a provider kept the address as the provider returned it
    const invitee = await createUser('John.Doe@gmail.com')
    const cookies = await loginAndGetCookie(owner.email, 'password123')
    const invite = (email: string): request.Test =>
      request(BASE_URL)
        .post(`/api/v1/tenants/${tenant.id}/invitations`)
        .set('Cookie', cookies)
        .send({ email, role: 'member' })

    const response = await invite('johndoe+work@gmail.com').expect(201)
    const invitation = await TenantInvitation.findOrFail(response.body.data.id)
    assert.equal(invitation.email, 'johndoe@gmail.com')
    const token = new URL(response.body.data.invitationLink).searchParams.get('token')

    await request(BASE_URL)
      .post(`/api/v1/invitations/${token}/accept`)
      .set('Cookie', await loginAndGetCookie(invitee.email, 'password123'))
      .expect(200)

    const again = await invite('John.Doe@gmail.com').expect(400)
    assert.equal(again.body.error, 'ValidationError')
    assert.equal(again.body.message, 'User is already a member of this tenant')
  })

  test('accepting as an existing member marks the invitation accepted', async ({ assert }) => {
    const { owner, member, tenant } = await createTeam()
    const { invitation, token } = await createInvitation(
      tenant,
      owner,
      member.email,
      DateTime.now().plus({ days: 1 })
    )
    const cookies = await loginAndGetCookie(member.email, 'password123')

    const response = await request(BASE_URL)
      .post(`/api/v1/invitations/${token}/accept`)
      .set('Cookie', cookies)
      .expect(400)

    assert.equal(response.body.error, 'AlreadyMember')
    await invitation.refresh()
    assert.equal(invitation.status, 'accepted')
  })

  test('invitations of a deleted inviter are still listed', async ({ assert }) => {
    const { owner, tenant } = await createTeam()
    const { invitation } = await createInvitation(
      tenant,
      owner,
      'invitee@example.com',
      DateTime.now().plus({ days: 1 })
    )
    await db.from('tenant_invitations').where('id', invitation.id).update({ invited_by_id: null })
    const cookies = await loginAndGetCookie(owner.email, 'password123')

    const response = await request(BASE_URL)
      .get(`/api/v1/tenants/${tenant.id}/invitations`)
      .set('Cookie', cookies)
      .expect(200)

    assert.deepEqual(response.body.data[0].invitedBy, { id: null, email: null, fullName: null })
  })
})

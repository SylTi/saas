import { test } from '@japa/runner'
import request from 'supertest'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import DiscountCode from '#models/discount_code'
import Subscription from '#models/subscription'
import SubscriptionTier from '#models/subscription_tier'
import Tenant from '#models/tenant'
import TenantInvitation from '#models/tenant_invitation'
import TenantMembership from '#models/tenant_membership'
import User from '#models/user'
import { AuditContext } from '#services/audit_context'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'
import { truncateAllTables } from '../bootstrap.js'

const BASE_URL = `http://${process.env.HOST}:${process.env.PORT}`

async function createUser(name: string, role: 'admin' | 'user' = 'user'): Promise<User> {
  return User.create({
    email: `${name}@example.com`,
    password: 'password123',
    role,
    emailVerified: true,
    mfaEnabled: false,
  })
}

async function createTenant(owner: User, type: 'personal' | 'team'): Promise<Tenant> {
  const tenant = await Tenant.create({
    name: `${type} of ${owner.email}`,
    slug: `${type}-${owner.id}`,
    ownerId: owner.id,
    type,
  })
  await TenantMembership.create({ userId: owner.id, tenantId: tenant.id, role: 'owner' })
  owner.currentTenantId = tenant.id
  await owner.save()
  return tenant
}

async function loginAsAdmin(): Promise<string[]> {
  const admin = await createUser('admin', 'admin')
  const response = await request(BASE_URL)
    .post('/api/v1/auth/login')
    .send({ email: admin.email, password: 'password123' })
    .set('Accept', 'application/json')
    .expect(200)
  const cookies = response.headers['set-cookie']
  return Array.isArray(cookies) ? cookies : []
}

test.group('Admin - delete user', (group) => {
  let auditEmit: sinon.SinonSpy

  group.each.setup(async () => {
    await truncateAllTables()
    auditEmit = sinon.spy(AuditContext.prototype, 'emit')
  })
  group.each.teardown(() => sinon.restore())

  function deletionWasAudited(): boolean {
    return auditEmit.calledWith(AUDIT_EVENT_TYPES.ADMIN_USER_DELETE)
  }

  test('deletes the user with their personal workspace and keeps joined workspaces', async ({
    assert,
  }) => {
    const cookies = await loginAsAdmin()
    const teamOwner = await createUser('team-owner')
    const team = await createTenant(teamOwner, 'team')
    const user = await createUser('user')
    const personal = await createTenant(user, 'personal')
    await TenantMembership.create({ userId: user.id, tenantId: team.id, role: 'admin' })
    const invitation = await TenantInvitation.create({
      tenantId: team.id,
      invitedById: user.id,
      email: 'invitee@example.com',
      token: TenantInvitation.generateToken(),
      status: 'pending',
      role: 'member',
      expiresAt: DateTime.now().plus({ days: 7 }),
    })
    const code = await DiscountCode.create({
      code: 'ONCE',
      discountType: 'percent',
      discountValue: 10,
      timesUsed: 1,
      isActive: true,
    })
    await db.table('discount_code_usages').insert({
      discount_code_id: code.id,
      user_id: user.id,
      tenant_id: team.id,
      used_at: new Date(),
    })

    await request(BASE_URL)
      .delete(`/api/v1/admin/users/${user.id}`)
      .set('Cookie', cookies)
      .expect(200)

    assert.isNull(await User.find(user.id))
    assert.isNull(await Tenant.find(personal.id))
    assert.isTrue(deletionWasAudited())

    // The team keeps everything except the membership of the deleted user
    assert.isNotNull(await Tenant.find(team.id))
    const members = await TenantMembership.query().where('tenantId', team.id)
    assert.deepEqual(
      members.map((member) => member.userId),
      [teamOwner.id]
    )
    await invitation.refresh()
    assert.isNull(invitation.invitedById)
    const usage = await db.from('discount_code_usages').where('tenant_id', team.id).first()
    assert.isNull(usage.user_id)
  })

  test('refuses while the user owns a team and changes nothing', async ({ assert }) => {
    const cookies = await loginAsAdmin()
    const user = await createUser('user')
    const personal = await createTenant(user, 'personal')
    const team = await createTenant(user, 'team')

    const response = await request(BASE_URL)
      .delete(`/api/v1/admin/users/${user.id}`)
      .set('Cookie', cookies)
      .expect(409)

    assert.include(response.body.message, team.name)
    assert.isNotNull(await User.find(user.id))
    assert.isNotNull(await Tenant.find(personal.id))
    assert.isNotNull(await Tenant.find(team.id))
    assert.isFalse(deletionWasAudited())
  })

  test('refuses while the personal workspace has other members', async ({ assert }) => {
    const cookies = await loginAsAdmin()
    const user = await createUser('user')
    const personal = await createTenant(user, 'personal')
    const guest = await createUser('guest')
    await TenantMembership.create({ userId: guest.id, tenantId: personal.id, role: 'member' })

    await request(BASE_URL)
      .delete(`/api/v1/admin/users/${user.id}`)
      .set('Cookie', cookies)
      .expect(409)

    assert.isNotNull(await User.find(user.id))
    assert.isNotNull(await Tenant.find(personal.id))
  })

  test('refuses while a provider still bills the personal workspace', async ({ assert }) => {
    const cookies = await loginAsAdmin()
    const user = await createUser('user')
    const personal = await createTenant(user, 'personal')
    const tier = await SubscriptionTier.findBySlugOrFail('tier1')
    await Subscription.createWithProvider(personal.id, tier.id, 'stripe', 'sub_1')

    await request(BASE_URL)
      .delete(`/api/v1/admin/users/${user.id}`)
      .set('Cookie', cookies)
      .expect(409)

    assert.isNotNull(await User.find(user.id))
    assert.isNotNull(await Tenant.find(personal.id))
    assert.isFalse(deletionWasAudited())
  })
})

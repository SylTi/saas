import { test } from '@japa/runner'
import request from 'supertest'
import sinon from 'sinon'
import { DateTime } from 'luxon'
import type User from '#models/user'
import { AUDIT_EVENT_TYPES } from '#constants/audit_events'
import { AuditContext } from '#services/audit_context'
import { truncateAllTables } from '../bootstrap.js'
import { adminCookies, expectAdminOnly } from './helpers/admin_access.js'
import { BASE_URL, createTenant, createUser } from './helpers/plugin_purchase_fixtures.js'

type Action = 'verify-email' | 'unverify-email'

test.group('Admin - e-mail verification', (group) => {
  let audit: sinon.SinonSpy

  group.each.setup(async () => {
    await truncateAllTables()
    audit = sinon.spy(AuditContext.prototype, 'emit')
  })
  group.each.teardown(() => sinon.restore())

  async function setVerified(user: User, verified: boolean): Promise<void> {
    user.emailVerified = verified
    user.emailVerifiedAt = verified ? DateTime.now() : null
    await user.save()
  }

  function send(action: Action, userId: number): request.Test {
    return request(BASE_URL).post(`/api/v1/admin/users/${userId}/${action}`)
  }

  test('verifies the address of one user', async ({ assert }) => {
    const cookies = await adminCookies()
    const user = await createUser()
    const other = await createUser()
    await setVerified(user, false)
    await setVerified(other, false)

    const response = await send('verify-email', user.id).set('Cookie', cookies).expect(200)

    await user.refresh()
    await other.refresh()
    assert.isTrue(user.emailVerified)
    assert.isBelow(Math.abs(user.emailVerifiedAt!.diffNow('seconds').seconds), 30)
    assert.isFalse(other.emailVerified)
    const { emailVerifiedAt, ...data } = response.body.data
    assert.deepEqual(data, { id: user.id, email: user.email, emailVerified: true })
    assert.equal(DateTime.fromISO(emailVerifiedAt).toMillis(), user.emailVerifiedAt!.toMillis())
    assert.isTrue(
      audit.calledWith(AUDIT_EVENT_TYPES.ADMIN_USER_VERIFY_EMAIL, { type: 'user', id: user.id })
    )
  })

  test('removes the verification of one user', async ({ assert }) => {
    const cookies = await adminCookies()
    const user = await createUser()
    const other = await createUser()
    await setVerified(user, true)
    await setVerified(other, true)

    const response = await send('unverify-email', user.id).set('Cookie', cookies).expect(200)

    await user.refresh()
    await other.refresh()
    assert.isFalse(user.emailVerified)
    assert.isNull(user.emailVerifiedAt)
    assert.isTrue(other.emailVerified)
    assert.deepEqual(response.body.data, {
      id: user.id,
      email: user.email,
      emailVerified: false,
      emailVerifiedAt: null,
    })
    assert.isTrue(
      audit.calledWith(AUDIT_EVENT_TYPES.ADMIN_USER_UNVERIFY_EMAIL, { type: 'user', id: user.id })
    )
  })

  for (const [action, verified, message] of [
    ['verify-email', true, 'User email is already verified'],
    ['unverify-email', false, 'User email is already unverified'],
  ] as const) {
    test(`${action} refuses an address already in that state`, async ({ assert }) => {
      const cookies = await adminCookies()
      const user = await createUser()
      await setVerified(user, verified)
      await user.refresh()
      const verifiedAt = user.emailVerifiedAt?.toMillis()

      await send(action, user.id)
        .set('Cookie', cookies)
        .expect(400, { error: 'ValidationError', message })

      await user.refresh()
      assert.equal(user.emailVerified, verified)
      assert.equal(user.emailVerifiedAt?.toMillis(), verifiedAt)
      assert.isFalse(audit.called)
    })

    test(`${action} answers 404 for an unknown user`, async () => {
      await send(action, 999_999)
        .set('Accept', 'application/json')
        .set('Cookie', await adminCookies())
        .expect(404)
    })

    test(`${action} is closed to everyone but platform admins`, async ({ assert }) => {
      const { owner } = await createTenant()
      const user = await createUser()
      await setVerified(user, !verified)

      await expectAdminOnly(() => send(action, user.id), [user, owner])

      await user.refresh()
      assert.equal(user.emailVerified, !verified)
    })
  }
})

import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import Tenant from '#models/tenant'
import TenantInvitation from '#models/tenant_invitation'
import TenantMembership from '#models/tenant_membership'
import type User from '#models/user'
import { systemOps } from '#services/system_operation_service'
import { tenantQuotaService } from '#services/tenant_quota_service'
import { isSameEmail } from '#utils/email'
import { setRlsContext } from '#utils/rls_context'

export type InvitationRefusal =
  'NOT_FOUND' | 'NOT_PENDING' | 'EXPIRED' | 'EMAIL_MISMATCH' | 'LIMIT_REACHED'

/**
 * Thrown when an invitation cannot be used, which rolls back the transaction it is used in.
 */
export class InvitationRefusedError extends Error {
  constructor(
    readonly reason: InvitationRefusal,
    message: string
  ) {
    super(message)
    this.name = 'InvitationRefusedError'
  }
}

/** An invitation that can be used, locked together with its tenant */
export interface LockedInvitation {
  invitation: TenantInvitation
  tenant: Tenant
}

export interface AcceptedInvitation extends LockedInvitation {
  /** False when the user was a member already */
  joined: boolean
}

function notFound(): InvitationRefusedError {
  return new InvitationRefusedError('NOT_FOUND', 'Invitation not found')
}

function assertPending({ status }: TenantInvitation): void {
  if (status !== 'pending') {
    throw new InvitationRefusedError('NOT_PENDING', `This invitation has been ${status}`)
  }
}

async function assertSentTo(invitation: TenantInvitation, email: string): Promise<void> {
  if (!(await isSameEmail(invitation.email, email))) {
    throw new InvitationRefusedError(
      'EMAIL_MISMATCH',
      'This invitation was sent to a different email address'
    )
  }
}

/**
 * Use of an invitation by the person who received its link.
 *
 * That person is not a member of the tenant yet, so RLS hides the tenant from them: these
 * operations run with the system identity, and the token and the email authorize them.
 */
export class InvitationService {
  /**
   * Accept an invitation for a signed-in user.
   *
   * @throws {InvitationRefusedError}
   */
  async accept(token: string, user: User): Promise<AcceptedInvitation> {
    return systemOps.withSystemContext(async (trx) => {
      const locked = await this.lockUsable(token, user.email, trx)
      return { ...locked, joined: await this.join(locked, user, trx) }
    })
  }

  /**
   * Decline an invitation for a signed-in user.
   *
   * @throws {InvitationRefusedError}
   */
  async decline(token: string, user: User): Promise<TenantInvitation> {
    return systemOps.withSystemContext(async (trx) => {
      const invitation = await TenantInvitation.query({ client: trx })
        .where('token', TenantInvitation.hashToken(token))
        .forUpdate()
        .first()
      if (!invitation) {
        throw notFound()
      }
      await assertSentTo(invitation, user.email)
      assertPending(invitation)

      invitation.status = 'declined'
      await invitation.save()
      return invitation
    })
  }

  /**
   * Lock the tenant, then the invitation, and check that `email` can use the invitation.
   * Until the transaction ends, it cannot be cancelled, declined or used a second time.
   *
   * @param trx - Transaction with the system identity. Its context is narrowed to the tenant.
   * @throws {InvitationRefusedError}
   */
  async lockUsable(
    token: string,
    email: string,
    trx: TransactionClientContract
  ): Promise<LockedInvitation> {
    const found = await TenantInvitation.query({ client: trx })
      .where('token', TenantInvitation.hashToken(token))
      .first()
    if (!found) {
      throw notFound()
    }
    await setRlsContext(trx, found.tenantId)

    // The tenant lock also serializes the member count checked in join()
    const tenant = await Tenant.query({ client: trx })
      .where('id', found.tenantId)
      .forUpdate()
      .preload('memberships')
      .first()
    const invitation = await TenantInvitation.query({ client: trx })
      .where('id', found.id)
      .forUpdate()
      .first()
    if (!tenant || !invitation) {
      throw notFound()
    }

    assertPending(invitation)
    if (invitation.isExpired()) {
      throw new InvitationRefusedError('EXPIRED', 'This invitation has expired')
    }
    await assertSentTo(invitation, email)

    return { invitation, tenant }
  }

  /**
   * Make a user a member of the tenant and use up the invitation.
   *
   * @param trx - The transaction that locked the invitation
   * @returns false when the user was a member already
   * @throws {InvitationRefusedError} when the tenant has no room left
   */
  async join(
    { invitation, tenant }: LockedInvitation,
    user: User,
    trx: TransactionClientContract
  ): Promise<boolean> {
    const isMember = tenant.memberships.some((membership) => membership.userId === user.id)

    if (!isMember) {
      const limits = await tenantQuotaService.getEffectiveLimits(tenant, trx)
      if (tenantQuotaService.willExceed(limits.members, tenant.memberships.length, 1)) {
        throw new InvitationRefusedError(
          'LIMIT_REACHED',
          'This tenant has reached its member limit'
        )
      }

      await TenantMembership.create(
        { userId: user.id, tenantId: tenant.id, role: invitation.role },
        { client: trx }
      )
      user.currentTenantId = tenant.id
      await user.useTransaction(trx).save()
    }

    invitation.status = 'accepted'
    await invitation.save()
    return !isMember
  }
}

export const invitationService = new InvitationService()

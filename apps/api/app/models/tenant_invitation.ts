import { DateTime } from 'luxon'
import { column, belongsTo } from '@adonisjs/lucid/orm'
import BaseModel from '#models/base_model'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import Tenant from '#models/tenant'
import User from '#models/user'
import { createHash, randomBytes } from 'node:crypto'

export type InvitationStatus = 'pending' | 'accepted' | 'declined' | 'expired'
export type InvitationRole = 'admin' | 'member' | 'viewer'

export default class TenantInvitation extends BaseModel {
  static table = 'tenant_invitations'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare tenantId: number

  @column()
  declare invitedById: number

  @column()
  declare email: string

  /**
   * Stores the SHA-256 hash of the token, not the plaintext.
   * The plaintext only exists when the invitation is created, for its link.
   */
  @column({ serializeAs: null })
  declare token: string

  @column()
  declare status: InvitationStatus

  @column()
  declare role: InvitationRole

  @column.dateTime()
  declare expiresAt: DateTime

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  @belongsTo(() => Tenant)
  declare tenant: BelongsTo<typeof Tenant>

  @belongsTo(() => User, { foreignKey: 'invitedById' })
  declare invitedBy: BelongsTo<typeof User>

  /**
   * Generate a unique invitation token (plaintext, see hashToken)
   */
  static generateToken(): string {
    return randomBytes(32).toString('hex')
  }

  /**
   * Hash a token using SHA-256, to store it or to look it up.
   * Migration 1769470000001 computes the same digest in SQL.
   */
  static hashToken(plainToken: string): string {
    return createHash('sha256').update(plainToken).digest('hex')
  }

  /**
   * Check if invitation has expired
   */
  isExpired(): boolean {
    return DateTime.now() > this.expiresAt
  }
}

/**
 * Encryption Key Rotation Command
 *
 * Re-encrypts all sensitive data with the current primary key.
 * Used when rotating encryption keys to migrate from old key to new key.
 *
 * Usage:
 *   node ace encryption:rotate --dry-run        # Preview what would be migrated
 *   node ace encryption:rotate                  # Migrate all encrypted fields
 *   node ace encryption:rotate --table=users    # Migrate specific table
 */

import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { encryptedColumnRegistry, type EncryptedColumn } from '#services/encrypted_columns'
import { encryptionService } from '#services/encryption_service'
import { systemOps } from '#services/system_operation_service'

interface RotationResult {
  processed: number
  updated: number
  errors: number
}

export default class EncryptionRotate extends BaseCommand {
  static commandName = 'encryption:rotate'
  static description = 'Re-encrypt all sensitive data with the current primary key'

  static options: CommandOptions = {
    startApp: true,
  }

  @flags.boolean({ description: 'Preview changes without modifying data' })
  declare dryRun: boolean

  @flags.string({ description: 'Only process specific table' })
  declare table: string

  @flags.number({ description: 'Batch size for processing rows', default: 100 })
  declare batchSize: number

  async run(): Promise<void> {
    this.logger.info('Encryption Key Rotation')
    this.logger.info('='.repeat(50))

    // Show current key info
    this.logger.info(`Primary key ID: ${encryptionService.getPrimaryKeyId()}`)
    this.logger.info(`Available keys: ${encryptionService.getKeyIds().join(', ')}`)
    this.logger.info('')

    // Filter columns if table specified
    const encryptedColumns = await encryptedColumnRegistry.all()
    const candidateColumns = this.table
      ? encryptedColumns.filter((c) => c.table === this.table)
      : encryptedColumns

    if (candidateColumns.length === 0) {
      this.logger.error(`No encrypted columns found for table: ${this.table}`)
      return
    }

    const columnsToProcess: EncryptedColumn[] = []
    for (const columnDef of candidateColumns) {
      const exists = await this.tableExists(columnDef.table)
      if (!exists) {
        this.logger.info(`Skipping ${columnDef.table}.${columnDef.column} (table not present)`)
        continue
      }
      columnsToProcess.push(columnDef)
    }

    if (columnsToProcess.length === 0) {
      this.logger.info('No matching encrypted tables are present in this deployment')
      return
    }

    // Preview mode
    if (this.dryRun) {
      this.logger.info('DRY RUN - No changes will be made')
      this.logger.info('')
    }

    let totalProcessed = 0
    let totalUpdated = 0
    let totalErrors = 0

    for (const columnDef of columnsToProcess) {
      const result = await this.processColumn(columnDef)
      totalProcessed += result.processed
      totalUpdated += result.updated
      totalErrors += result.errors
    }

    this.logger.info('')
    this.logger.info('='.repeat(50))
    this.logger.info('Summary:')
    this.logger.info(`  Total rows processed: ${totalProcessed}`)
    this.logger.info(`  Total rows updated: ${totalUpdated}`)
    this.logger.info(`  Total errors: ${totalErrors}`)

    if (totalErrors > 0) {
      this.logger.error('Some rows were not rotated. Keep the old key configured and run again.')
      this.exitCode = 1
    }

    if (this.dryRun) {
      this.logger.info('')
      this.logger.info('This was a dry run. Run without --dry-run to apply changes.')
    }
  }

  private async processColumn(columnDef: EncryptedColumn): Promise<RotationResult> {
    const { table, column, idColumn, tenantIdColumn } = columnDef

    this.logger.info(`Processing ${table}.${column}...`)

    // Get total count
    const total = await systemOps.withSystemContext(async (trx) => {
      const countResult = await trx.from(table).whereNotNull(column).count('* as total').first()
      return Number(countResult?.total || 0)
    })

    if (total === 0) {
      this.logger.info(`  No rows with encrypted data`)
      return { processed: 0, updated: 0, errors: 0 }
    }

    this.logger.info(`  Found ${total} rows with data`)

    const totals: RotationResult = { processed: 0, updated: 0, errors: 0 }

    // Page by ID rather than offset, so rows deleted during the run cannot shift others out of view
    let lastId: number | null = 0
    while (lastId !== null) {
      const afterId: number = lastId
      lastId = await systemOps.withSystemContext(async (trx) => {
        const rows = await trx
          .from(table)
          .select(tenantIdColumn ? [idColumn, column, tenantIdColumn] : [idColumn, column])
          .whereNotNull(column)
          .where(idColumn, '>', afterId)
          .orderBy(idColumn)
          .limit(this.batchSize)

        for (const row of rows) {
          await this.processRow(trx, columnDef, row, totals)
        }

        return rows.length > 0 ? (rows[rows.length - 1][idColumn] as number) : null
      })

      if (lastId !== null) {
        this.logger.info(`  Processed ${totals.processed}/${total} rows`)
      }
    }

    this.logger.info(`  Updated: ${totals.updated}, Errors: ${totals.errors}`)
    return totals
  }

  private async processRow(
    trx: TransactionClientContract,
    columnDef: EncryptedColumn,
    row: Record<string, unknown>,
    totals: RotationResult
  ): Promise<void> {
    const { table, column, idColumn } = columnDef
    const value = row[column] as string
    const rowId = row[idColumn] as number

    totals.processed++
    if (!value || encryptionService.isEncryptedWithPrimaryKey(value)) return

    let newValue: string
    try {
      newValue = this.rotateValue(value, columnDef.aadTemplate(row))
    } catch (error) {
      totals.errors++
      this.logger.error(
        `  Error processing ${table}.${column} id=${rowId}: ${(error as Error).message}`
      )
      return
    }

    if (!this.dryRun) {
      // Only replace the value that was read, never a concurrent change
      const updatedRows = await trx
        .from(table)
        .where(idColumn, rowId)
        .where(column, value)
        .update({ [column]: newValue }, idColumn)

      if (updatedRows.length === 0) {
        totals.errors++
        this.logger.error(`  Skipped ${table}.${column} id=${rowId}: changed during rotation`)
        return
      }
    }

    totals.updated++
  }

  /**
   * Encrypt a stored value with the primary key. Plaintext values are encrypted as they are.
   */
  private rotateValue(value: string, aad?: string): string {
    let plaintext: string
    try {
      plaintext = encryptionService.decrypt(value, aad)
    } catch {
      // Try without AAD (for data encrypted before AAD was added)
      plaintext = encryptionService.decrypt(value)
    }

    return encryptionService.encrypt(plaintext, aad)
  }

  private async tableExists(table: string): Promise<boolean> {
    const result = await db.rawQuery<{ rows: Array<{ exists: boolean }> }>(
      'SELECT to_regclass(?::text) IS NOT NULL AS exists',
      [`public.${table}`]
    )
    return result.rows[0].exists
  }
}

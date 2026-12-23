import { importOptional } from '#utils/optional_import'

/**
 * A column whose values are encrypted with the encryption service.
 */
export interface EncryptedColumn {
  table: string
  column: string
  idColumn: string
  tenantIdColumn: string | null
  // Must build the same AAD as the model that owns the column (undefined = no AAD).
  // The row holds idColumn, column and, when set, tenantIdColumn.
  aadTemplate: (row: Record<string, unknown>) => string | undefined
}

/**
 * Contract of the optional `#services/encrypted_columns_extension` module, which
 * must export an array of this type named `encryptedColumnsExtension`.
 */
export type EncryptedColumnsExtension = readonly EncryptedColumn[]

const CORE_ENCRYPTED_COLUMNS: readonly EncryptedColumn[] = [
  {
    table: 'users',
    column: 'mfa_secret',
    idColumn: 'id',
    tenantIdColumn: null,
    aadTemplate: () => undefined,
  },
  {
    table: 'oauth_accounts',
    column: 'access_token',
    idColumn: 'id',
    tenantIdColumn: null,
    aadTemplate: () => undefined,
  },
  {
    table: 'oauth_accounts',
    column: 'refresh_token',
    idColumn: 'id',
    tenantIdColumn: null,
    aadTemplate: () => undefined,
  },
]

/**
 * Lists every encrypted column of this deployment, including those of an optional
 * installed module. An installed module that fails to load throws: skipping its
 * columns would leave them on a key the operator is about to remove.
 */
export class EncryptedColumnRegistry {
  constructor(private loadExtension: () => Promise<EncryptedColumnsExtension | null>) {}

  async all(): Promise<EncryptedColumn[]> {
    const extension = await this.loadExtension()
    return [...CORE_ENCRYPTED_COLUMNS, ...(extension ?? [])]
  }
}

export const encryptedColumnRegistry = new EncryptedColumnRegistry(async () => {
  const module = await importOptional(
    // @ts-ignore - Optional module: not installed by default
    () => import('#services/encrypted_columns_extension'),
    'services/encrypted_columns_extension'
  )
  return module ? module.encryptedColumnsExtension : null
})

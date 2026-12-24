import { EncryptionService } from '#services/encryption_service'
import { importOptional } from '#utils/optional_import'

/**
 * A column whose values are encrypted with the encryption service.
 */
export interface EncryptedColumn {
  table: string
  column: string
  // For a JSONB column: path of the encrypted text inside it
  jsonPath?: string[]
  // Only the rows with these values hold the encrypted value (all rows when undefined)
  rowFilter?: Readonly<Record<string, string>>
  idColumn: string
  // Set it when the policies let only the tenant of a row change it
  tenantIdColumn: string | null
  // Must build the same AAD as the model that owns the column (undefined = no AAD).
  // The row holds idColumn, the encrypted value under column and, when set, tenantIdColumn.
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
  {
    // API key of the AI provider, written by encryption_helper.ts of the chatbot plugin. The
    // AAD names a table that the plugin does not use: the key is in the config of the tenant.
    table: 'plugin_states',
    column: 'config',
    jsonPath: ['providerConfig', 'api_key_encrypted'],
    rowFilter: { plugin_id: 'chatbot' },
    idColumn: 'id',
    tenantIdColumn: 'tenant_id',
    aadTemplate: () =>
      EncryptionService.buildAAD({ table: 'plugin_chatbot_provider_configs', field: 'api_key' }),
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

import { assert } from '@japa/assert'
import { apiClient } from '@japa/api-client'
import app from '@adonisjs/core/services/app'
import type { Config } from '@japa/runner/types'
import { pluginAdonisJS } from '@japa/plugin-adonisjs'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import { resolvePluginMigrationDirsSync } from '@saas/config/plugins/migrations'
import { loadAllPluginManifests } from '@saas/config/plugins/server'
import { importOptional } from '#utils/optional_import'

/**
 * This file is imported by the "bin/test.ts" entrypoint file
 */

/**
 * Get the connection of the table owner (superuser) for operations that need to bypass RLS.
 * Used for truncate, seed, and other admin operations in tests.
 */
function getAdminDb() {
  return db.connection('postgres_admin')
}

/**
 * Seed plugin_db_state for plugins that have migrations.
 * This ensures the schema version check passes during boot.
 */
async function seedPluginDbState(): Promise<void> {
  const adminDb = getAdminDb()

  const pluginSchemaVersions = resolvePluginMigrationDirsSync().map((migration) => ({
    pluginId: migration.pluginId,
    schemaVersion: migration.schemaVersion,
  }))

  for (const { pluginId, schemaVersion } of pluginSchemaVersions) {
    const existing = await adminDb.from('plugin_db_state').where('plugin_id', pluginId).first()
    if (existing) {
      continue
    }

    await adminDb.table('plugin_db_state').insert({
      plugin_id: pluginId,
      schema_version: schemaVersion,
      updated_at: new Date().toISOString(),
    })
  }
}

/**
 * Seed base subscription tiers required by most tests.
 * Uses admin connection to bypass RLS.
 */
async function seedBaseTiers(): Promise<void> {
  const adminDb = getAdminDb()
  // Check if tiers already exist
  const existingTiers = await adminDb.from('subscription_tiers').select('slug')
  const existingSlugs = new Set(existingTiers.map((t) => t.slug))

  const now = new Date().toISOString()
  const baseTiers = [
    {
      slug: 'free',
      name: 'Free',
      level: 0,
      max_team_members: 5,
      price_monthly: 0,
      yearly_discount_percent: 0,
      is_active: true,
      created_at: now,
      updated_at: now,
    },
    {
      slug: 'tier1',
      name: 'Tier 1',
      level: 1,
      max_team_members: 20,
      price_monthly: 999,
      yearly_discount_percent: 20,
      is_active: true,
      created_at: now,
      updated_at: now,
    },
    {
      slug: 'tier2',
      name: 'Tier 2',
      level: 2,
      max_team_members: null,
      price_monthly: 2999,
      yearly_discount_percent: 20,
      is_active: true,
      created_at: now,
      updated_at: now,
    },
  ]

  for (const tier of baseTiers) {
    if (!existingSlugs.has(tier.slug)) {
      // Use table insert instead of rawQuery to handle null values properly
      await adminDb.table('subscription_tiers').insert({
        slug: tier.slug,
        name: tier.name,
        level: tier.level,
        max_team_members: tier.max_team_members,
        price_monthly: tier.price_monthly,
        yearly_discount_percent: tier.yearly_discount_percent,
        is_active: tier.is_active,
        created_at: tier.created_at,
        updated_at: tier.updated_at,
      })
    }
  }
}

/**
 * Keep the tables that exist, in the given order. An optional plugin or module that is not
 * installed has no table; any other truncation error must surface.
 */
async function existingTables(names: string[]): Promise<string[]> {
  const rows = await getAdminDb()
    .from('pg_tables')
    .where('schemaname', 'public')
    .whereIn('tablename', names)
    .select('tablename')
  const existing = new Set(rows.map((row) => row.tablename))
  return names.filter((name) => existing.has(name))
}

/**
 * Tables declared in the plugin.meta.json `tables` of the registered plugins.
 */
async function pluginManifestTables(): Promise<string[]> {
  const manifests = await loadAllPluginManifests()
  return [...manifests.values()].flatMap(
    (manifest) => manifest.tables?.map((table) => table.name) ?? []
  )
}

/**
 * Truncate all tables with CASCADE to handle foreign key constraints.
 * This is more reliable than the default truncate for tables with circular references.
 * Uses admin connection to bypass RLS.
 */
export async function truncateAllTables(): Promise<void> {
  const adminDb = getAdminDb()

  // Tables of an optional module, when it is installed
  const extension = await importOptional(
    // @ts-ignore - Optional module: may not exist in this repository
    () => import('./bootstrap_enterprise.js'),
    'tests/bootstrap_enterprise'
  )
  const extensionTables: string[] = extension?.enterpriseTables ?? []

  // Plugin tables (may have data from plugin tests): those plugin manifests declare, plus these
  const pluginTables = [
    'plugin_experiments_events',
    'plugin_experiments_assignments',
    'plugin_experiments_variants',
    'plugin_experiments_experiments',
    'plugin_experiments_role_resource_grants',
    'plugin_experiments_role_abilities',
    'plugin_experiments_role_members',
    'plugin_experiments_roles',
    'plugin_forms_form_analytics',
    'plugin_forms_responses',
    'plugin_forms_forms',
    'plugin_forms_role_resource_grants',
    'plugin_forms_role_abilities',
    'plugin_forms_role_members',
    'plugin_forms_roles',
    'plugin_support_activity_log',
    'plugin_support_comments',
    'plugin_support_tickets',
    'plugin_chatbot_messages',
    'plugin_chatbot_conversations',
    'plugin_chatbot_knowledge_docs',
    'plugin_chatbot_provider_configs',
    'plugin_messaging_messages',
    'plugin_messaging_participants',
    'plugin_messaging_conversations',
    'plugin_notifications_preferences',
    'plugin_permission_grants',
    'plugin_states',
    'plugin_db_state',
  ]

  // Core tables (always exist)
  const coreTables = [
    'discount_code_usages',
    'discount_codes',
    'coupons',
    'processed_webhook_events',
    'rate_limits',
    'plugin_purchase_refunds',
    'plugin_purchases',
    'plugin_purchasable_prices',
    'prices',
    'products',
    'subscription_tier_plugins',
    'payment_customers',
    'subscriptions',
    'auth_tokens',
    'notifications',
    'tenant_invitations',
    'tenant_memberships',
    'email_verification_tokens',
    'password_reset_tokens',
    'login_history',
    'oauth_accounts',
    'tenants',
    'users',
  ]

  // One statement empties each table once. One per table repeats the cascade of the others, which
  // takes seconds, and two overlapping runs could deadlock on the tables they already locked
  const optionalTables = new Set([
    ...extensionTables,
    ...(await pluginManifestTables()),
    ...pluginTables,
  ])
  const tables = [...(await existingTables([...optionalTables])), ...coreTables]
  const tableList = tables.map((table) => `"${table}"`).join(', ')
  await adminDb.rawQuery(`TRUNCATE TABLE ${tableList} RESTART IDENTITY CASCADE`)

  // Re-seed base tiers after truncation
  await seedBaseTiers()

  // Re-seed plugin db state so schema version checks pass
  await seedPluginDbState()
}

/**
 * Configure Japa plugins in the plugins array.
 * Learn more - https://japa.dev/docs/runner-config#plugins-optional
 */
export const plugins: Config['plugins'] = [assert(), apiClient(), pluginAdonisJS(app)]

/**
 * Configure lifecycle function to run before and after all the
 * tests.
 *
 * The setup functions are executed before all the tests
 * The teardown functions are executed after all the tests
 */
export const runnerHooks: Required<Pick<Config, 'setup' | 'teardown'>> = {
  setup: [
    async () => {
      // Truncate all tables at the start of the test run to ensure clean state
      await truncateAllTables()
    },
  ],
  teardown: [],
}

/**
 * Configure suites by tapping into the test suite instance.
 * Learn more - https://japa.dev/docs/test-suites#lifecycle-hooks
 */
export const configureSuite: Config['configureSuite'] = (suite) => {
  if (['browser', 'functional', 'e2e'].includes(suite.name)) {
    return suite.setup(() => testUtils.httpServer().start())
  }
}

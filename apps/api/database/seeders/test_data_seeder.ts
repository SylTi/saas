import { BaseSeeder } from '@adonisjs/lucid/seeders'
import { DateTime } from 'luxon'
import app from '@adonisjs/core/services/app'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import User from '#models/user'
import Tenant from '#models/tenant'
import TenantMembership from '#models/tenant_membership'
import SubscriptionTier from '#models/subscription_tier'
import Subscription from '#models/subscription'
import Product from '#models/product'
import Price, { type PriceInterval } from '#models/price'
import Coupon from '#models/coupon'
import DiscountCode from '#models/discount_code'
import PluginPurchasablePrice from '#models/plugin_purchasable_price'
import PluginPurchase from '#models/plugin_purchase'
import { getMainAppPluginId } from '@saas/config/plugins/server'
import {
  resolvePluginMigrationDirsSync,
  resolvePluginTestSeedersSync,
} from '@saas/config/plugins/migrations'
import { runPluginTestSeeders } from '#services/plugins/plugin_test_seed_service'
import { systemOps } from '#services/system_operation_service'
import { importOptional } from '#utils/optional_import'

export default class extends BaseSeeder {
  async run(): Promise<void> {
    // Skip in production
    if (app.inProduction) {
      console.log('Skipping test data seeder in production')
      return
    }

    console.log('Seeding test data...')

    // System RLS context, local to the transaction. Models without a tenant-scoped policy
    // are written directly; the others need the context of their tenant.
    const users = await systemOps.withSystemContext(async (trx) => {
      // Create subscription tiers
      await this.seedSubscriptionTiers()

      // Create products and prices
      await this.seedProductsAndPrices()

      // Create test users with personal tenants
      const seededUsers = await this.seedUsers()

      // Create team tenants
      await this.seedTenants(seededUsers)

      // Prices and a completed purchase for the notes demo credit pack
      await this.seedPluginPurchases(seededUsers, trx)

      // Create coupons
      await this.seedCoupons()

      // Create discount codes
      await this.seedDiscountCodes()

      return seededUsers
    })

    // Seed the test data of an optional module, when it is installed
    const extension = await importOptional(
      // @ts-ignore - Optional module: may not exist in this repository
      () => import('./test_data_seeder_enterprise.js'),
      'database/seeders/test_data_seeder_enterprise'
    )
    await extension?.seedEnterpriseData(users)

    // Enable plugins for tenants
    await systemOps.withSystemContext((trx) => this.seedPluginStates(trx))

    // Seed optional plugin-specific mock data
    await this.seedPluginTestData()

    console.log('Test data seeding complete!')
  }

  private async seedSubscriptionTiers(): Promise<void> {
    const tiers = [
      {
        slug: 'free',
        name: 'Free',
        level: 0,
        maxTeamMembers: 1,
        priceMonthly: 0,
        yearlyDiscountPercent: 0,
        features: { storage: '1GB', support: 'community' },
        isActive: true,
      },
      {
        slug: 'tier1',
        name: 'Pro',
        level: 1,
        maxTeamMembers: 5,
        priceMonthly: 999,
        yearlyDiscountPercent: 20,
        features: { storage: '10GB', support: 'email', analytics: true },
        isActive: true,
      },
      {
        slug: 'tier2',
        name: 'Enterprise',
        level: 2,
        maxTeamMembers: 50,
        priceMonthly: 4999,
        yearlyDiscountPercent: 25,
        features: { storage: '100GB', support: 'priority', analytics: true, sso: true },
        isActive: true,
      },
    ]

    for (const tierData of tiers) {
      const existing = await SubscriptionTier.findBySlug(tierData.slug)
      if (existing) {
        console.log(`  Tier already exists: ${tierData.slug}`)
        continue
      }
      await SubscriptionTier.create(tierData)
      console.log(`  Created tier: ${tierData.slug}`)
    }
  }

  private async seedUsers(): Promise<Record<string, User>> {
    const testUsers = [
      {
        key: 'freeUser',
        email: 'free@test.com',
        password: 'password123',
        fullName: 'Free User',
        role: 'user' as const,
        emailVerified: true,
        tier: 'free',
      },
      {
        key: 'proUser',
        email: 'pro@test.com',
        password: 'password123',
        fullName: 'Pro User',
        role: 'user' as const,
        emailVerified: true,
        tier: 'tier1',
      },
      {
        key: 'enterpriseUser',
        email: 'enterprise@test.com',
        password: 'password123',
        fullName: 'Enterprise User',
        role: 'user' as const,
        emailVerified: true,
        tier: 'tier2',
        // Cancelled at the provider: active until the end of the paid period, then it does not renew
        cancelledSubscriptionId: 'sub_test_cancelled',
      },
      {
        key: 'adminUser',
        email: 'admin@test.com',
        password: 'password123',
        fullName: 'Admin User',
        role: 'admin' as const,
        emailVerified: true,
        tier: 'tier2',
      },
      {
        key: 'tenantOwner',
        email: 'owner@test.com',
        password: 'password123',
        fullName: 'Tenant Owner',
        role: 'user' as const,
        emailVerified: true,
      },
      {
        key: 'tenantMember',
        email: 'member@test.com',
        password: 'password123',
        fullName: 'Tenant Member',
        role: 'user' as const,
        emailVerified: true,
      },
      {
        key: 'unverified',
        email: 'unverified@test.com',
        password: 'password123',
        fullName: 'Unverified User',
        role: 'user' as const,
        emailVerified: false,
      },
    ]

    const users: Record<string, User> = {}

    for (const userData of testUsers) {
      const existing = await User.findBy('email', userData.email)
      if (existing) {
        console.log(`  User already exists: ${userData.email}`)
        users[userData.key] = existing
        continue
      }

      const user = await User.create({
        email: userData.email,
        password: userData.password,
        fullName: userData.fullName,
        role: userData.role,
        emailVerified: userData.emailVerified,
      })

      // Create personal tenant for each user (tenant is the billing unit)
      const personalTenant = await Tenant.create({
        name: `${userData.fullName}'s Workspace`,
        slug: `personal-${userData.key}`,
        type: 'personal',
        ownerId: user.id,
        balance: userData.key === 'tenantOwner' ? 5000 : 0,
        balanceCurrency: 'usd',
      })

      // Create owner membership
      await TenantMembership.create({
        userId: user.id,
        tenantId: personalTenant.id,
        role: 'owner',
      })

      // Set current tenant
      user.currentTenantId = personalTenant.id
      await user.save()

      // Create subscription for the tenant if tier specified
      if (userData.tier) {
        const tier = await SubscriptionTier.findBySlug(userData.tier)
        if (tier?.isActive) {
          await Subscription.create({
            tenantId: personalTenant.id,
            tierId: tier.id,
            status: 'active',
            startsAt: DateTime.now(),
            expiresAt: userData.tier === 'free' ? null : DateTime.now().plus({ years: 1 }),
            ...(userData.cancelledSubscriptionId && {
              providerName: process.env.PAYMENT_PROVIDER ?? 'stripe',
              providerSubscriptionId: userData.cancelledSubscriptionId,
              cancelAtPeriodEnd: true,
            }),
          })
        }
      }

      users[userData.key] = user
      console.log(`  Created user: ${userData.email} with personal tenant`)
    }

    return users
  }

  private async seedProductsAndPrices(): Promise<void> {
    // Read provider from env (default: stripe)
    const provider = (process.env.PAYMENT_PROVIDER ?? 'stripe') as string
    const isMoR = provider === 'paddle' || provider === 'lemonsqueezy' || provider === 'polar'
    const taxBehavior = isMoR ? 'inclusive' : 'exclusive'

    // Provider-prefixed test IDs
    const prefixMap: Record<string, string> = {
      stripe: '',
      paddle: 'pdl_',
      lemonsqueezy: 'ls_',
      polar: 'pol_',
    }
    const prefix = prefixMap[provider] ?? ''

    const tierConfigs: Array<{
      slug: string
      providerProductId: string
      prices: Array<{ providerPriceId: string; interval: PriceInterval; unitAmount: number }>
    }> = [
      {
        slug: 'tier1',
        providerProductId: `${prefix}prod_test_tier1`,
        prices: [
          {
            providerPriceId: `${prefix}price_test_tier1_month`,
            interval: 'month',
            unitAmount: 1999,
          },
          {
            providerPriceId: `${prefix}price_test_tier1_year`,
            interval: 'year',
            unitAmount: 19990,
          },
        ],
      },
      {
        slug: 'tier2',
        providerProductId: `${prefix}prod_test_tier2`,
        prices: [
          {
            providerPriceId: `${prefix}price_test_tier2_month`,
            interval: 'month',
            unitAmount: 4999,
          },
          {
            providerPriceId: `${prefix}price_test_tier2_year`,
            interval: 'year',
            unitAmount: 49990,
          },
        ],
      },
    ]

    for (const config of tierConfigs) {
      const tier = await SubscriptionTier.findBySlug(config.slug)
      if (!tier) {
        console.log(`  Tier not found for product seed: ${config.slug}`)
        continue
      }

      let product = await Product.findByTierAndProvider(tier.id, provider)
      if (!product) {
        product = await Product.create({
          tierId: tier.id,
          provider,
          providerProductId: config.providerProductId,
        })
        console.log(`  Created product for tier: ${config.slug} (provider: ${provider})`)
      }

      const existingPrices = await Price.query()
        .where('productId', product.id)
        .where('provider', provider)

      if (existingPrices.length > 0) {
        continue
      }

      for (const price of config.prices) {
        await Price.create({
          productId: product.id,
          provider,
          providerPriceId: price.providerPriceId,
          interval: price.interval,
          currency: 'usd',
          unitAmount: price.unitAmount,
          taxBehavior: taxBehavior as 'inclusive' | 'exclusive',
          isActive: true,
        })
      }
      console.log(`  Created prices for tier: ${config.slug} (provider: ${provider})`)
    }
  }

  private async seedTenants(users: Record<string, User>): Promise<void> {
    const owner = users['tenantOwner']
    const member = users['tenantMember']

    if (!owner || !member) {
      console.log('  Skipping team tenant creation - required users not found')
      return
    }

    // Check if tenant already exists
    const existingTenant = await Tenant.findBy('slug', 'test-team')
    if (existingTenant) {
      console.log('  Tenant already exists: test-team')
      return
    }

    // Create team tenant
    const tenant = await Tenant.create({
      name: 'Test Team',
      slug: 'test-team',
      type: 'team',
      ownerId: owner.id,
      balance: 10000,
      balanceCurrency: 'usd',
    })

    // Add owner as member
    await TenantMembership.create({
      userId: owner.id,
      tenantId: tenant.id,
      role: 'owner',
    })

    // Add member
    await TenantMembership.create({
      userId: member.id,
      tenantId: tenant.id,
      role: 'member',
    })

    // Update current tenant for users
    owner.currentTenantId = tenant.id
    await owner.save()
    member.currentTenantId = tenant.id
    await member.save()

    // Create tenant subscription
    const tier = await SubscriptionTier.findBySlug('tier1')
    if (tier?.isActive) {
      await Subscription.create({
        tenantId: tenant.id,
        tierId: tier.id,
        status: 'active',
        startsAt: DateTime.now(),
        expiresAt: DateTime.now().plus({ years: 1 }),
      })
    }

    console.log(`  Created team tenant: ${tenant.name} with 2 members`)
  }

  /**
   * Demo one-off purchase declared by the notes plugin ("notes-credits-100"):
   * one price per payment provider, and one completed Stripe purchase on the
   * test-team tenant (the notes plugin test seeder credits its balance).
   */
  private async seedPluginPurchases(
    users: Record<string, User>,
    trx: TransactionClientContract
  ): Promise<void> {
    console.log('Seeding plugin purchasable prices...')

    const pluginId = 'notes'
    const sku = 'notes-credits-100'
    const providerPriceIds: Record<string, string> = {
      stripe: 'price_notes_credits_100',
      paddle: 'pdl_price_notes_credits_100',
      lemonsqueezy: 'ls_variant_notes_credits_100',
      polar: 'pol_product_notes_credits_100',
    }

    const prices: Record<string, PluginPurchasablePrice> = {}
    for (const [provider, providerPriceId] of Object.entries(providerPriceIds)) {
      prices[provider] = await PluginPurchasablePrice.updateOrCreate(
        { pluginId, sku, provider },
        { providerPriceId, currency: 'usd', unitAmount: 500, isActive: true },
        { client: trx }
      )
    }
    console.log(`  Seeded ${sku} prices for: ${Object.keys(providerPriceIds).join(', ')}`)

    const tenant = await Tenant.findBy('slug', 'test-team')
    if (!tenant) {
      return
    }

    await systemOps.withTenantContext(tenant.id, (tenantTrx) =>
      PluginPurchase.updateOrCreate(
        { provider: 'stripe', providerPaymentId: 'cs_test_seed_notes_credits' },
        {
          tenantId: tenant.id,
          pluginId,
          sku,
          purchasablePriceId: prices.stripe.id,
          providerPaymentReference: 'pi_test_seed_notes_credits',
          amount: 500,
          currency: 'usd',
          purchasedByUserId: users['tenantOwner']?.id ?? null,
          completedAt: DateTime.now(),
          refundedAmount: 0,
          refundedAt: null,
        },
        { client: tenantTrx }
      )
    )
    console.log('  Seeded a completed notes credit pack purchase for tenant: test-team')
  }

  private async seedCoupons(): Promise<void> {
    const coupons = [
      {
        code: 'WELCOME50',
        description: 'Welcome bonus - $50 credit',
        creditAmount: 5000,
        currency: 'usd',
        expiresAt: DateTime.now().plus({ months: 6 }),
        isActive: true,
      },
      {
        code: 'TESTCREDIT',
        description: 'Test coupon - $10 credit',
        creditAmount: 1000,
        currency: 'usd',
        expiresAt: DateTime.now().plus({ days: 30 }),
        isActive: true,
      },
      {
        code: 'EXPIRED',
        description: 'Expired coupon',
        creditAmount: 500,
        currency: 'usd',
        expiresAt: DateTime.now().minus({ days: 1 }),
        isActive: true,
      },
      {
        code: 'INACTIVE',
        description: 'Inactive coupon',
        creditAmount: 500,
        currency: 'usd',
        expiresAt: DateTime.now().plus({ months: 1 }),
        isActive: false,
      },
    ]

    for (const couponData of coupons) {
      const existing = await Coupon.findByCode(couponData.code)
      if (existing) {
        console.log(`  Coupon already exists: ${couponData.code}`)
        continue
      }
      await Coupon.create(couponData)
      console.log(`  Created coupon: ${couponData.code}`)
    }
  }

  private async seedDiscountCodes(): Promise<void> {
    const discountCodes = [
      {
        code: 'SAVE20',
        description: '20% off your purchase',
        discountType: 'percent' as const,
        discountValue: 20,
        maxUses: 100,
        maxUsesPerTenant: 1,
        expiresAt: DateTime.now().plus({ months: 3 }),
        isActive: true,
      },
      {
        code: 'FLAT10',
        description: '$10 off',
        discountType: 'fixed' as const,
        discountValue: 1000,
        currency: 'usd',
        minAmount: 2000,
        maxUses: 50,
        maxUsesPerTenant: 1,
        expiresAt: DateTime.now().plus({ months: 1 }),
        isActive: true,
      },
      {
        code: 'UNLIMITED',
        description: '10% off - unlimited uses',
        discountType: 'percent' as const,
        discountValue: 10,
        maxUses: null,
        maxUsesPerTenant: null,
        expiresAt: null,
        isActive: true,
      },
    ]

    for (const codeData of discountCodes) {
      const existing = await DiscountCode.findByCode(codeData.code)
      if (existing) {
        console.log(`  Discount code already exists: ${codeData.code}`)
        continue
      }
      await DiscountCode.create(codeData)
      console.log(`  Created discount code: ${codeData.code}`)
    }
  }

  private async seedPluginStates(trx: TransactionClientContract): Promise<void> {
    console.log('Seeding plugin states...')

    // Get all tenants to enable plugins for
    const tenants = await Tenant.all()

    // Plugins to enable for all tenants
    const pluginsToEnable = [
      getMainAppPluginId(),
      'notes',
      'mcp',
      'chatbot',
      'notifications',
      'messaging',
      'forms',
      'support',
    ]

    for (const tenant of tenants) {
      await systemOps.withTenantContext(tenant.id, async (tenantTrx) => {
        for (const pluginId of pluginsToEnable) {
          // Use raw upsert to avoid any model issues
          await tenantTrx.rawQuery(
            `
          INSERT INTO plugin_states (tenant_id, plugin_id, version, enabled, config, installed_at, updated_at)
          VALUES (?, ?, '1.0.0', true, '{}', NOW(), NOW())
          ON CONFLICT (tenant_id, plugin_id)
          DO UPDATE SET enabled = true, updated_at = NOW()
          `,
            [tenant.id, pluginId]
          )
          console.log(`  Enabled plugin ${pluginId} for tenant: ${tenant.slug}`)
        }
      })
    }

    // Seed plugin_db_state for plugins with migrations so boot-time
    // schema checks pass (the migration rows are lost on DB reset).
    // Source of truth is plugin.meta.json via @saas/config resolver.
    const pluginSchemaVersions = resolvePluginMigrationDirsSync().map((migration) => ({
      pluginId: migration.pluginId,
      schemaVersion: migration.schemaVersion,
    }))

    for (const { pluginId, schemaVersion } of pluginSchemaVersions) {
      await trx.rawQuery(
        `
        INSERT INTO plugin_db_state (plugin_id, schema_version, updated_at)
        VALUES (?, ?, NOW())
        ON CONFLICT (plugin_id)
        DO UPDATE SET schema_version = ?, updated_at = NOW()
        `,
        [pluginId, schemaVersion, schemaVersion]
      )
    }
    console.log('  Plugin schema versions seeded')
  }

  private async seedPluginTestData(): Promise<void> {
    const seeders = resolvePluginTestSeedersSync()

    if (seeders.length === 0) {
      console.log('No plugin test seeders found')
      return
    }

    console.log(`Seeding plugin test data from ${seeders.length} plugin(s)...`)
    const { executed, skipped } = await runPluginTestSeeders(seeders, console)
    console.log(
      `  Plugin test seeder execution complete (executed=${executed}, skipped=${skipped})`
    )
  }
}

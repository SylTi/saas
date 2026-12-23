import { indexPolicies } from '@adonisjs/bouncer'
import { defineConfig } from '@adonisjs/core/app'
import { indexEntities } from '@adonisjs/core/generators'

export default defineConfig({
  hooks: { init: [indexEntities(), indexPolicies()] },
  /*
  |--------------------------------------------------------------------------
  | Experimental flags
  |--------------------------------------------------------------------------
  |
  | The following features will be enabled by default in the next major release
  | of AdonisJS. You can opt into them today to avoid any breaking changes
  | during upgrade.
  |
  */
  experimental: {
    mergeMultipartFieldsAndFiles: true,
    shutdownInReverseOrder: true,
  },

  /*
  |--------------------------------------------------------------------------
  | Commands
  |--------------------------------------------------------------------------
  |
  | List of ace commands to register from packages. The application commands
  | will be scanned automatically from the "./commands" directory.
  |
  */
  commands: [
    () => import('@adonisjs/core/commands'),
    () => import('@adonisjs/lucid/commands'),
    () => import('@adonisjs/session/commands'),
    () => import('@adonisjs/bouncer/commands'),
  ],

  /*
  |--------------------------------------------------------------------------
  | Service providers
  |--------------------------------------------------------------------------
  |
  | List of service providers to import and register when booting the
  | application
  |
  */
  providers: [
    () => import('@adonisjs/core/providers/app_provider'),
    () => import('@adonisjs/core/providers/hash_provider'),
    {
      file: () => import('@adonisjs/core/providers/repl_provider'),
      environment: ['repl', 'test'],
    },
    () => import('@adonisjs/core/providers/vinejs_provider'),
    () => import('@adonisjs/cors/cors_provider'),
    () => import('@adonisjs/lucid/database_provider'),
    () => import('@adonisjs/session/session_provider'),
    () => import('@adonisjs/auth/auth_provider'),
    () => import('@adonisjs/ally/ally_provider'),
    () => import('@adonisjs/bouncer/bouncer_provider'),
    () => import('@adonisjs/limiter/limiter_provider'),
    () => import('@adonisjs/shield/shield_provider'),
    // Warns when the database role bypasses RLS, refuses to start when DB_ENFORCE_RLS is on
    {
      file: () => import('#providers/database_role_provider'),
      environment: ['web'],
    },
    // Keeps plugin migration history valid when the checkout directory changes
    {
      file: () => import('#providers/plugin_migration_history_provider'),
      environment: ['console'],
    },
    // Plugin system boot - loads plugins, validates capabilities, mounts routes
    // Runs in web and test environments. In test, boot is skipped unless PLUGINS_BOOT_IN_TESTS=true.
    // Migrations run independently via database.ts config.
    {
      file: () => import('#providers/plugin_boot_provider'),
      environment: ['web', 'test'],
    },
  ],

  /*
  |--------------------------------------------------------------------------
  | Preloads
  |--------------------------------------------------------------------------
  |
  | List of modules to import before starting the application.
  |
  */
  preloads: [
    () => import('#start/routes'),
    () => import('#start/kernel'),
    () => import('#start/limiter'),
    // Plugin routes mounting - MUST be after kernel.ts so named middleware are available
    () => import('#start/plugin_routes_mount'),
    // Reports secrets that fall back to APP_KEY in production
    {
      file: () => import('#start/secret_warnings'),
      environment: ['web'],
    },
    // Dev: sync API port to frontend .env file
    () => import('#start/dev_port_sync').catch(() => {}),
  ],

  /*
  |--------------------------------------------------------------------------
  | Tests
  |--------------------------------------------------------------------------
  |
  | List of test suites to organize tests by their type. Feel free to remove
  | and add additional suites.
  |
  */
  tests: {
    suites: [
      {
        files: ['tests/unit/**/*.spec.{ts,js}', '../../plugins/*/tests/unit/**/*.spec.{ts,js}'],
        name: 'unit',
        timeout: 2000,
      },
      {
        files: [
          'tests/functional/**/*.spec.{ts,js}',
          '../../plugins/*/tests/api/**/*.spec.{ts,js}',
        ],
        name: 'functional',
        timeout: 30000,
      },
    ],
    forceExit: false,
  },
})

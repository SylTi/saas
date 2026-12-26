import { defineConfig, devices } from '@playwright/test'
import { apiOrigin, webOrigin } from './e2e/setup/targets'

const api = new URL(apiOrigin)

// Playwright's default testMatch file pattern
const SPEC_FILES = '*.@(spec|test).?(c|m)[jt]s?(x)'

/**
 * Playwright E2E Test Configuration
 * See https://playwright.dev/docs/test-configuration
 */
export default defineConfig({
  // Global setup
  globalSetup: './e2e/setup/global-setup.ts',

  // Test files: the app's own (e2e/) and each plugin's (plugins/<id>/e2e/), from the monorepo root
  testDir: '../..',
  testMatch: [`apps/web/e2e/**/${SPEC_FILES}`, `plugins/*/e2e/**/${SPEC_FILES}`],

  // Run tests in files in parallel
  fullyParallel: true,

  // Fail the build on CI if you accidentally left test.only in the source code
  forbidOnly: !!process.env.CI,

  // Retry on CI only
  retries: process.env.CI ? 2 : 0,

  // Opt out of parallel tests on CI
  workers: process.env.CI ? 1 : undefined,

  // Reporter to use
  reporter: [['html', { outputFolder: 'playwright-report' }], ['list', { printSteps: true }]],

  // Test timeout (default 30s is too tight for login + navigation in production builds)
  timeout: 60 * 1000,

  // Shared settings for all the projects
  use: {
    // Base URL to use in actions like `await page.goto('/')`
    baseURL: webOrigin,

    // Collect trace when retrying the failed test
    trace: 'on-first-retry',

    // Take screenshot on failure
    screenshot: 'only-on-failure',
  },

  // Configure projects for major browsers
  // Note: Only Chromium is enabled by default for WSL compatibility
  // Uncomment firefox/webkit if running on native Linux or CI
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    // {
    //   name: 'firefox',
    //   use: { ...devices['Desktop Firefox'] },
    // },
    // {
    //   name: 'webkit',
    //   use: { ...devices['Desktop Safari'] },
    // },
  ],

  // Output folder for test artifacts
  outputDir: 'test-results',

  // Start both API and frontend servers for E2E tests
  webServer: [
    {
      // API server (AdonisJS)
      command: 'cd ../api && NODE_ENV=test node ace serve',
      url: apiOrigin,
      reuseExistingServer: !process.env.CI,
      timeout: 120 * 1000,
      env: {
        NODE_ENV: 'test',
        HOST: api.hostname,
        PORT: api.port,
        FRONTEND_URL: webOrigin,
      },
    },
    {
      // Frontend server (Next.js) — always start fresh to avoid port collisions with other dev servers
      command: 'pnpm run build && pnpm run start',
      url: webOrigin,
      reuseExistingServer: false,
      timeout: 300 * 1000, // More time for build + start on slower FS
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PORT: new URL(webOrigin).port,
        NEXT_PUBLIC_API_URL: apiOrigin,
        API_URL: apiOrigin,
        // `next build` runs as production, which only trusts listed API origins; E2E_API_URL may not be one.
        TRUST_UNLISTED_API_ORIGINS: 'true',
        USER_COOKIE_SECRET: 'test_key_for_testing_only_change_in_production',
      },
    },
  ],
})

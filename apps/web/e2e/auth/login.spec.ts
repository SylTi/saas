import { test, expect, type Page } from '@playwright/test'
import { getHomePath } from '../setup/design'
import { SKELETON_TRANSLATIONS } from '../../lib/i18n/skeleton-translations'

const TEST_USER = {
  email: 'free@test.com',
  password: 'password123',
} as const

async function login(page: Page, email: string, password: string): Promise<void> {
  const home = await getHomePath()
  await page.goto('/login')
  await page.getByLabel(/email address/i).fill(email)
  await page.getByLabel(/password/i).fill(password)

  const submitButton = page.locator('form').getByRole('button', { name: /sign in/i })
  await submitButton.click()

  // If still on login page after 5s, React hydration may not have been ready — retry click
  try {
    await page.waitForURL(`**${home}`, { timeout: 5000 })
  } catch {
    await submitButton.click()
    await page.waitForURL(`**${home}`, { timeout: 45000 })
  }
}

test.describe('Login Page', () => {
  test('keeps one sign-in title on direct visits and client navigation', async ({ page }) => {
    const expected = SKELETON_TRANSLATIONS.en['auth.login.pageTitle']

    await page.goto('/login')
    await expect(page.getByLabel(/email address/i)).toBeVisible()
    await expect(page).toHaveTitle(expected)
    await expect(page.locator('head > title')).toHaveCount(1)

    await page.goto('/')
    await page.locator('header a[href="/login"]').click()
    await expect(page).toHaveURL('/login')
    await expect(page).toHaveTitle(expected)
    await expect(page.locator('head > title')).toHaveCount(1)
  })

  test('logs in with valid credentials and reaches the home page', async ({ page }) => {
    const home = await getHomePath()
    await page.context().clearCookies()
    await login(page, TEST_USER.email, TEST_USER.password)

    await expect(page).toHaveURL(home, { timeout: 10000 })
    // The home page may draw its own chrome; the profile page keeps the skeleton header.
    await page.goto('/profile')
    await expect(page.getByTestId('user-menu')).toBeVisible()
  })
})

import { expect, test, type Route } from '@playwright/test'
import { SKELETON_TRANSLATIONS } from '../../lib/i18n/skeleton-translations'

test('a late guest design response leaves one sign-in title', async ({ page }) => {
  // A missing public file renders the shared guest shell without a session.
  const guestPage = '/missing-page.html'
  const pending = Promise.withResolvers<Route>()
  await page.route(guestPage, async (route) => {
    if (route.request().headers()['next-action']) pending.resolve(route)
    else await route.continue()
  })
  await page.goto(guestPage)
  const action = await pending.promise
  try {
    await page.locator('header a[href="/login"]').click()
  } finally {
    await action.continue()
  }

  // The action inherits the page's 404 status. Only a loaded design gives it a non-null ID.
  const response = await action.request().response()
  expect(await response?.text()).toMatch(/"designId":"[^"]+"/)
  await expect(page).toHaveURL('/login')
  await expect(page).toHaveTitle(SKELETON_TRANSLATIONS.en['auth.login.pageTitle'])
  await expect(page.locator('head > title')).toHaveCount(1)
})

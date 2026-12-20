import { expect, test } from '@playwright/test'

test('guest navigation resolves the configured design on the server', async ({ page }) => {
  // A missing public file renders the shared guest shell without a session.
  const navigation = page.waitForResponse((response) =>
    Boolean(response.request().headers()['next-action'])
  )
  await page.goto('/missing-page.html')

  // The action inherits the page's 404 status. Only a loaded design gives it a non-null ID.
  const response = await navigation
  expect(await response.text()).toMatch(/"designId":"[^"]+"/)
})

import { test, expect } from '@playwright/test'
test('two browser contexts compete for a time and recover from expiry', async ({ browser }) => {
  const pages = await Promise.all([browser.newPage(), browser.newPage()])
  await Promise.all(
    pages.map(async (p) => {
      await p.goto('http://localhost:4201/demo/book?lang=en')
      await p.locator('.choice').last().click()
      await p.locator('.choice').last().click()
      await p.locator('.dates button').nth(4).click()
      await expect(p.locator('.slots button').first()).toBeVisible()
    }),
  )
  const [a, b] = pages
  await a.clock.install()
  await a.locator('.slots button').first().click()
  await expect(a.locator('.heldFor')).toBeVisible()
  await b.locator('.slots button').first().click()
  await expect(b.locator('[role=alert]')).toBeVisible()
  await a.locator('footer .primary').click()
  await a.locator('[formcontrolname=name]').fill('Demo')
  await a.clock.fastForward(301000)
  await expect(a.locator('.slots')).toBeVisible()
  await expect(a.locator('[role=alert]')).toContainText(/expired/i)
  await Promise.all(pages.map((p) => p.context().close()))
})

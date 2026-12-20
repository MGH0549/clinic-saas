import { expect, test, type Locator } from '@playwright/test'
test('keyboard-only booking walkthrough in Arabic', async ({ page }) => {
  await page.goto('http://localhost:4201/demo?lang=ar')
  const tabTo = async (target: Locator) => {
    await expect(target).toBeVisible()
    for (let i = 0; i < 65; i++) {
      if (await target.evaluate((el) => document.activeElement === el)) return
      await page.keyboard.press('Tab')
    }
    await expect(target).toBeFocused()
  }
  const activate = async (target: Locator) => {
    await tabTo(target)
    await page.keyboard.press('Enter')
  }
  await activate(page.locator('footer a'))
  await activate(page.locator('.choice').first())
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    /\u0627\u062e\u062a\u0631 \u0627\u0644\u0637\u0628\u064a\u0628/,
  )
  await activate(page.locator('.choice').first())
  await expect(page.locator('.dates button').nth(3)).toBeEnabled()
  await activate(page.locator('.dates button').nth(3))
  await activate(page.locator('.slots button').first())
  await expect(page.locator('.heldFor')).toBeVisible()
  await activate(page.locator('footer .primary'))
  await tabTo(page.locator('[formcontrolname=name]'))
  await page.keyboard.insertText('مريض تجريبي')
  await tabTo(page.locator('[formcontrolname=phone]'))
  await page.keyboard.type('010' + String(Date.now()).slice(-8))
  await activate(page.locator('footer .primary'))
  await tabTo(page.locator('input[type=checkbox]'))
  await page.keyboard.press('Space')
  await activate(page.locator('footer .primary'))
  await expect(page.locator('.check')).toBeVisible()
  await activate(page.locator('a[href^="/a/"]'))
  page.on('dialog', (dialog) => dialog.accept())
  await activate(page.locator('button.danger'))
  await expect(page.locator('.cancelled')).toBeVisible()
})

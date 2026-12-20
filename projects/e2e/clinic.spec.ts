import { test, expect, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
const staff = 'http://localhost:4200',
  clinic = 'http://localhost:4201/demo'
async function access(p: Page) {
  const { violations } = await new AxeBuilder({ page: p })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze()
  expect
    .soft(
      violations
        .filter((v) => ['serious', 'critical'].includes(v.impact || ''))
        .map((v) => [v.id, v.nodes[0].target]),
    )
    .toEqual([])
}
async function login(p: Page, lang: string) {
  await p.goto(staff + '/login?lang=' + lang)
  await p.locator('section.login>button').click()
  await expect(p.locator('.board')).toBeVisible()
}
for (const lang of ['ar', 'en']) {
  test('booking, calendar, cancellation ' + lang, async ({ page: p, context }) => {
    const errors: string[] = []
    p.on('pageerror', (e) => errors.push(e.message))
    p.on('console', (m) => {
      if (m.text().includes('Content Security Policy')) errors.push('CSP')
    })
    await p.setViewportSize({ width: 390, height: 844 })
    const response = await p.goto(clinic + '?lang=' + lang)
    expect(await response!.text()).toContain('og:title')
    await expect(p.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr')
    await access(p)
    await p.locator('footer a').click()
    await p.locator('.choice').first().click()
    await p.locator('.choice').first().click()
    await p.locator('.dates button').nth(1).click()
    const time = p.locator('.slots button').first()
    await time.click()
    await expect(p.locator('.heldFor')).toBeVisible()
    await access(p)
    await p.locator('footer .primary').click()
    const name = 'Demo ' + Date.now()
    await p.locator('[formcontrolname=name]').fill(name)
    await p.locator('[formcontrolname=phone]').fill('010' + String(Date.now()).slice(-8))
    await p.locator('footer .primary').click()
    await p.locator('input[type=checkbox]').uncheck()
    await p.locator('footer .primary').click()
    await expect(p.locator('.check')).toBeVisible()
    const dash = await context.newPage()
    await login(dash, lang)
    await dash.locator('.filters button').nth(2).click()
    await expect(dash.locator('.ap').filter({ hasText: name })).toBeVisible()
    await dash.close()
    await p.locator('a[href^="/a/"]').click()
    if (lang === 'en') {
      await p.locator('main > button.primary').click()
      await p.locator('.dates button').nth(2).click()
      await p.locator('.slots button').last().click()
      await p.locator('footer .primary').click()
      await expect(p.locator('.check')).toBeVisible()
      await p.locator('a[href^="/a/"]').click()
    }
    p.on('dialog', (d) => d.accept())
    await p.locator('button.danger').click()
    await expect(p.locator('.cancelled')).toBeVisible()
    expect(errors).toEqual([])
  })
}
test('refresh, modules, language and failure redirects', async ({ page: p }) => {
  await login(p, 'ar')
  await p.reload()
  await expect(p.locator('.board')).toBeVisible()
  await p.locator('ui-lang button').click()
  await expect(p.locator('html')).toHaveAttribute('dir', 'ltr')
  await access(p)
  let expired = true,
    refreshCount = 0
  await p.route('**/v1/auth/refresh', async (route) => {
    refreshCount++
    await route.continue()
  })
  await p.route('**/v1/doctors?*', async (route) => {
    if (!expired) return route.continue()
    expired = false
    await route.fulfill({ status: 401 })
  })
  await p.locator('a[href="/appointments"]').click()
  await expect(p.locator('tbody tr').first()).toBeVisible()
  await expect.poll(() => refreshCount).toEqual(1)
  await expect(p.locator('mat-progress-bar')).toHaveCount(0)
  const failures: string[] = []
  p.on('response', (r) => {
    if (r.status() >= 400) failures.push(new URL(r.url()).pathname)
  })
  p.on('pageerror', (e) => failures.push(e.message))
  for (const link of await p.locator('.side nav a').all()) {
    await link.click()
    await p.waitForTimeout(400)
    await expect(p.locator('main h1').first()).toBeVisible()
  }
  for (const tab of await p.locator('nav.tabs a').all()) {
    await tab.click()
    await p.waitForTimeout(400)
  }
  expect(failures).toEqual([])
  await p.route('**/v1/auth/refresh', (r) => r.fulfill({ status: 401 }))
  await p.reload()
  await expect(p).toHaveURL(/login/)
})

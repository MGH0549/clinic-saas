import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { generate } from 'otplib'
import { randomUUID } from 'node:crypto'
const app = 'http://localhost:4203'
async function login(p: Page, i = 0) {
  const a = JSON.parse(readFileSync('.local/test-owner.json', 'utf8')).accounts[i]
  await p.goto(app + '/login?lang=en')
  await p.locator('[name=email]').fill(a.email)
  await p.locator('[name=password]').fill(a.password)
  await p.locator('.login .primary').click()
  await expect(p.locator('[name=code]')).toBeVisible()
  if (Date.now() % 30000 > 28500) await p.waitForTimeout(1600)
  await p.locator('[name=code]').fill(await generate({ secret: a.secret }))
  await p.locator('.login .primary').click()
  await expect(p.locator('.side')).toBeVisible()
}
test('platform conversion, pricing, suspension and support consent', async ({
  page: p,
  browser,
}) => {
  p.setDefaultTimeout(8000)
  const id = 'sample-' + randomUUID().slice(0, 8)
  await p.goto('http://localhost:4202/?lang=en')
  await expect(p.locator('#pricing article')).toHaveCount(3)
  await p.locator('#demo button').click()
  await expect(p.locator('[name=clinic_name]')).toBeFocused()
  await p.locator('[name=clinic_name]').fill(id)
  await p.locator('[name=contact_name]').fill('Test contact')
  await p.locator('[name=phone]').fill('010' + Date.now().toString().slice(-8))
  for (const s of await p.locator('#demo select').all()) await s.selectOption({ index: 1 })
  await p.locator('[name=consent]').check()
  await p.locator('#demo button').click()
  await expect(p.locator('#demo [role=status]')).toBeVisible()
  const leaks: string[] = []
  p.on('request', (r) => {
    if (r.url().includes('/v1/') && !r.url().includes('/v1/platform/')) leaks.push('path')
  })
  p.on('response', async (r) => {
    if (
      r.url().includes('/v1/') &&
      r.ok() &&
      /"(patient_id|full_name|diagnosis|birth_date|vitals)"/.test(await r.text().catch(() => ''))
    )
      leaks.push('response')
  })
  await login(p)
  const nav = (n: string) => p.locator('nav a[href="/' + n + '"]').click()
  const button = (s: string) => p.getByRole('button', { name: s, exact: true }).first().click()
  const field = (s: string) => p.locator('dialog [name=' + s + ']')
  const confirm = async () => {
    await p.locator('dialog .primary').click()
    await expect(p.locator('dialog')).not.toBeVisible()
    await expect(p.locator('progress')).toHaveCount(0)
  }
  await nav('demos')
  await button(id)
  await button('Convert to trial')
  await field('slug').fill(id)
  await field('email').fill(id + '@example.test')
  await field('plan_id').selectOption({ index: 1 })
  await confirm()
  await expect(p.locator('h1')).toHaveText(id)
  await button('Suspend clinic')
  await field('name').fill(id)
  await confirm()
  await expect(p.getByText('Suspended', { exact: true })).toBeVisible()
  await nav('plans')
  await expect(p.getByText('Trial days', { exact: true })).toBeVisible()
  await expect(p.locator('[role=alert]')).toHaveCount(0)
  await button('Change price')
  await field('price_cents').fill('345')
  await field('effective_from').fill('2035-01-02T12:00')
  await confirm()
  await expect(p.locator('article small').first()).toContainText('345')
  const clinic = await browser.newPage()
  await clinic.goto('http://localhost:4200/login?lang=en')
  await clinic.locator('section.login>button').click()
  await expect(clinic.locator('.board')).toBeVisible()
  const cid = (await (await clinic.request.get('http://localhost:4200/config.json')).json())
    .clinicId
  await nav('support')
  await button('Request support access')
  await field('clinic_id').selectOption(cid)
  await field('reason').fill(id)
  await confirm()
  await clinic.locator('a[href="/settings/support"]').click()
  await clinic
    .locator('article')
    .filter({ hasText: id })
    .getByRole('button', { name: 'Approve' })
    .click()
  await expect(clinic.locator('article').filter({ hasText: id })).toContainText('Approved')
  await p.goto(app + '/support?lang=en')
  const popup = p.waitForEvent('popup')
  await p
    .locator('tr')
    .filter({ hasText: id })
    .getByRole('button', { name: 'Start support session' })
    .click()
  const support = await popup
  await expect(support.locator('clinic-banner')).toContainText('Active support session', {
    timeout: 10000,
  })
  await expect(clinic.locator('clinic-banner')).toContainText('Active support session', {
    timeout: 10000,
  })
  await clinic.locator('clinic-banner button').click()
  await expect(clinic.locator('clinic-banner button')).toHaveCount(0)
  await expect.poll(() => support.isClosed(), { timeout: 12000 }).toBe(true)
  expect(leaks).toEqual([])
  await clinic.close()
})
for (const [i, role] of [
  [1, 'sales'],
  [2, 'support'],
] as const)
  test('platform role ' + role, async ({ page: p }) => {
    await login(p, i)
    await p.goto(app + '/plans')
    await expect(p.locator('nav a[href="/clinics"]')).toBeVisible()
    await expect(p.locator('nav a[href="/plans"]')).toHaveCount(0)
    if (i === 1) await expect(p.locator('nav a[href="/support"]')).toHaveCount(0)
  })

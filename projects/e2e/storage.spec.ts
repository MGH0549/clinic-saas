import { test, expect } from '@playwright/test'
import { unzipSync } from 'fflate'
test('private export and scanned upload', async ({ page: p }) => {
  await p.goto('http://localhost:4200/login?lang=en')
  await p.locator('section.login>button').click()
  await p.locator('nav a[href="/settings"]').click()
  await p.locator('[href="/settings/data"]').click()
  await p.getByRole('button', { name: 'Export records' }).click()
  const file = p.locator('a').filter({ hasText: 'ZIP' })
  await expect(file).toBeVisible({ timeout: 15000 })
  const archive = await p.request.get((await file.getAttribute('href'))!)
  expect(archive.ok()).toBeTruthy()
  expect(unzipSync(await archive.body())['patients.csv'].length).toBeGreaterThan(50)
  if (process.platform !== 'win32') return
  await p.locator('nav a[href="/patients"]').click()
  await p.locator('tbody td:first-child a').first().click()
  await p.getByRole('button', { name: 'Attachments' }).click()
  const name = 'fixture-' + Date.now() + '.png'
  await p
    .locator('input[type=file]')
    .setInputFiles({
      name,
      mimeType: 'image/png',
      buffer: await p.locator('ui-brand').screenshot(),
    })
  const button = p.locator('button').filter({ hasText: name })
  await expect(button).toBeEnabled({ timeout: 25000 })
  await button.click()
  await expect(p.locator('img[alt=Attachments]')).toHaveJSProperty('complete', true)
  await expect
    .poll(() =>
      p.locator('img[alt=Attachments]').evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0)
})

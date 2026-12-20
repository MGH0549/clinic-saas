import { readFileSync } from 'node:fs'
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate'
import { test, expect } from '@playwright/test'
test.use({ baseURL: 'http://localhost:4200' })
test.beforeEach(async ({ page: p }) => {
  p.setDefaultTimeout(7000)
  await p.goto('/login?lang=en')
  await p.locator('section.login>button').click()
  await expect(p.locator('.board')).toBeVisible()
  p.on('dialog', (d) => d.accept())
  p.on('response', (r) => {
    if (r.status() >= 400)
      console.log(r.status(), new URL(r.url()).pathname.split('/').slice(0, 3).join('/'))
  })
})
test('patient, visit, prescription and payment', async ({ page: p }) => {
  await p.locator('nav a[href="/patients"]').click()
  await p.locator('tbody td:first-child a').first().click()
  await p.locator('.card.row button.primary').first().click()
  await p.locator('.card.row:has(select) button.primary').click()
  await p.locator('.history summary').click()
  await p.locator('[formcontrolname=allergies]').fill('Test allergy')
  await p.locator('.history button').click()
  await expect(p.locator('.history button')).toBeDisabled()
  await p.reload()
  await expect(p.locator('.history .alert')).toContainText('Test allergy')
  await p.locator('[formcontrolname=draft]').fill('Demo visit')
  for (const field of await p.locator('section.card:not(.history) .fields input').all())
    await field.fill('Example')
  await p.locator('section.card:not(.history) > .row button').nth(1).click()
  await expect(p.locator('.toast')).toBeVisible()
  await p.locator('section.card .primary').click()
  await expect(p.locator('article')).toContainText('Demo visit')
  await p.emulateMedia({ media: 'print' })
  await expect(p.locator('.paper.rx')).toBeVisible()
  expect((await p.pdf({ preferCSSPageSize: true })).length).toBeGreaterThan(1000)
  await p.emulateMedia({ media: 'screen' })
  await p.locator('h1 a').click()
  await p.locator('a[href^="/billing/invoices/new"]').click()
  await p.locator('[formcontrolname=description]').fill('Example service')
  await p.locator('[formcontrolname=price]').fill('123.45')
  await p.locator('section.card button.primary').click()
  await expect(p.locator('.draft')).toBeVisible()
  await p.locator('fieldset button.primary').click()
  await expect(p.locator('fieldset input')).toHaveValue('123.45')
  await p.locator('fieldset button.primary').click()
  await expect(p.locator('.paid')).toBeVisible()
  await p.emulateMedia({ media: 'print' })
  await expect(p.locator('.paper.receipt')).toBeVisible()
  expect((await p.pdf({ preferCSSPageSize: true })).length).toBeGreaterThan(1000)
})
test('import and find patient', async ({ page: p }) => {
  await p.locator('nav a[href="/settings"]').click()
  await p.locator('[href="/settings/data"]').click()
  const phone = '010' + String(Date.now()).slice(-8)
  const book = unzipSync(readFileSync('projects/shared-ui/assets/patients.xlsx')),
    sheet = 'xl/worksheets/sheet1.xml'
  const rows = Array.from({ length: 5000 }, (_, i) => {
    const number = '010' + String((Number(phone.slice(3)) + i) % 100000000).padStart(8, '0')
    return (
      '<row r="' +
      (i + 2) +
      '"><c r="A' +
      (i + 2) +
      '" t="inlineStr"><is><t>Demo Import ' +
      i +
      '</t></is></c><c r="B' +
      (i + 2) +
      '" t="inlineStr"><is><t>' +
      number +
      '</t></is></c></row>'
    )
  })
  book[sheet] = strToU8(
    strFromU8(book[sheet]).replace('</sheetData>', rows.join('') + '</sheetData>'),
  )
  await p.locator('input[type=file]').setInputFiles({
    name: 'patients.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(zipSync(book)),
  })
  await p.locator('fieldset button.primary').click({ timeout: 20000 })
  await expect(p.locator('fieldset section').first().locator('button')).toHaveCount(3, {
    timeout: 40000,
  })
  await expect(p.locator('progress')).toHaveJSProperty('value', 5000)
  await p.locator('nav a[href="/patients"]').click()
  await p.locator('input[type=search]').fill(phone)
  await expect(p.locator('tbody')).toContainText('Demo Import')
})
test('pair a TV and call a walk-in', async ({ page: p, context }) => {
  await p.locator('nav a[href="/settings"]').click()
  const icon = await p.locator('ui-brand').screenshot()
  await p
    .locator('input[type=file]')
    .setInputFiles({ name: 'test-logo.png', mimeType: 'image/png', buffer: icon })
  await expect(p.locator('form img.avatar')).toBeVisible()
  await p.locator('form button.primary').click()
  await expect(p.locator('.toast')).toBeVisible()
  await p.locator('[href="/settings/tv"]').click()
  await p.locator('fieldset button.primary').click()
  const tv = await context.newPage()
  await tv.goto('/tv/demo')
  await tv.locator('input').fill(await p.locator('fieldset code').innerText())
  await tv.locator('main button:not(.link)').first().click()
  await expect(tv.locator('.stage')).toBeVisible()
  const queue = await context.newPage()
  await queue.goto('/queue')
  await queue.locator('.section>.between button.primary').click()
  await queue.locator('section.card input').fill('010000000')
  await queue.locator('section.card button').first().click()
  const ticket = queue.locator('.grid>.col').first().locator('.card').last()
  await expect(ticket.locator('button')).toBeVisible()
  const number = await ticket.locator('b').innerText()
  await ticket.locator('button').click()
  await expect(tv.locator('.center strong')).toHaveText(number)
  await p.locator('button.danger').click()
})

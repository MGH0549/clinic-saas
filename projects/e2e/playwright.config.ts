import { defineConfig } from '@playwright/test'
export default defineConfig({
  workers: 1,
  timeout: 60000,
  outputDir: '../../.local/playwright',
  use: {
    launchOptions: { executablePath: process.env['CHROMIUM'] },
    serviceWorkers: 'block',
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    env: { CLINIC_E2E: '1' },
    command: 'node infra/demo.mjs',
    cwd: '../..',
    url: 'http://localhost:4200/config.json',
    reuseExistingServer: false,
    timeout: 150000,
  },
})

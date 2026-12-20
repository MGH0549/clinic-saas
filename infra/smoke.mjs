import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
const project = 'clinic-check-' + randomBytes(6).toString('hex')
const env = { ...process.env, SMOKE_SECRET: randomBytes(24).toString('hex') }
const compose = (...args) =>
  execFileSync('docker', ['compose', '-p', project, '-f', 'infra/smoke.yml', ...args], {
    env,
    stdio: 'inherit',
  })
try {
  compose('up', '--wait', '--wait-timeout', '120')
  const run = (service, script, ...args) =>
    execFileSync(
      'docker',
      ['compose', '-p', project, '-f', 'infra/smoke.yml', 'exec', '-T', service, ...args],
      {
        env,
        input: readFileSync(script, 'utf8').trim().replaceAll('\r', ''),
        stdio: ['pipe', 'inherit', 'inherit'],
      },
    )
  run(
    'api',
    'infra/check.mjs',
    'env',
    'DATABASE_URL_MIGRATE=postgres://postgres:' + env.SMOKE_SECRET + '@db/postgres',
    'node',
    '--input-type=module',
  )
  run('db', 'infra/restore.sh', 'sh')
} catch {
  compose('logs', 'api', 'migrate', 'worker')
  process.exitCode = 1
} finally {
  compose('down', '-v')
}

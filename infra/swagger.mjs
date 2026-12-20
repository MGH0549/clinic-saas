import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { seedPlatform } from './platform.mjs'
import { build } from '../apps/api/src/container.ts'
import { config } from '../packages/shared/index.ts'
import { connect, one, sql } from '../packages/db/index.ts'
import { migrate } from '../packages/db/migrate.ts'
import { provision } from '../packages/core/clinics/index.ts'

const secret = () => randomBytes(32).toString('hex')
const file = '.local/swagger-secrets.json'
mkdirSync('.local', { recursive: true })
if (!existsSync(file)) {
  writeFileSync(
    file,
    JSON.stringify({
      DEMO_OWNER: secret(),
      DEMO_API: secret(),
      DEMO_WORKER: secret(),
      jwt: secret(),
      password: secret().slice(0, 24),
    }),
    { flag: 'wx', mode: 0o600 },
  )
}
const { DEMO_OWNER, DEMO_API, DEMO_WORKER, jwt, password } = JSON.parse(readFileSync(file, 'utf8'))
const compose = (...args) =>
  execFileSync('docker', ['compose', '-p', 'clinic-swagger', '-f', 'infra/swagger.yml', ...args], {
    env: { ...process.env, DEMO_OWNER, DEMO_API, DEMO_WORKER },
    stdio: 'inherit',
  })
compose('up', '-d', '--wait')
const url = (role, pass) => 'postgres://' + role + ':' + pass + '@127.0.0.1:55432/clinic'
const owner = url('app_owner', DEMO_OWNER)
await migrate(owner)
const email = 'admin@example.test'
let platformEnv
process.env.PLATFORM_NOTIFY_URL = ''
const db = connect(owner)
try {
  const clinic = () => one(db, sql`select id from clinics where slug='demo'`)
  if (!(await clinic())) {
    Object.assign(process.env, {
      DATABASE_URL_MIGRATE: owner,
      CLINIC_NAME: 'Demo Clinic',
      CLINIC_SLUG: 'demo',
      ADMIN_EMAIL: email,
      ADMIN_PASSWORD: password,
    })
    await provision()
    delete process.env.ADMIN_PASSWORD
    delete process.env.DATABASE_URL_MIGRATE
  }
  const { id: clinicId } = await clinic()
  platformEnv = await seedPlatform(db, false, clinicId, '55432')
  writeFileSync(
    '.local/swagger-login.json',
    JSON.stringify({ clinicId, email, password }, null, 2),
    { mode: 0o600 },
  )
} finally {
  await db.destroy()
}
const base = 'http://127.0.0.1:3000'
const app = await build(
  config.parse({
    ...platformEnv,
    OWNER_APP_BASE_URL: base,
    NODE_ENV: 'development',
    DATABASE_URL: url('app_user', DEMO_API),
    REDIS_URL: 'redis://127.0.0.1:56379',
    JWT_ACCESS_SECRET: jwt,
    APP_BASE_URL: base,
    PUBLIC_BOOKING_BASE_URL: base,
  }),
  async (data) =>
    writeFileSync('.local/swagger-inbox.json', JSON.stringify(data, null, 2), { mode: 0o600 }),
)
try {
  await app.listen({ host: '127.0.0.1', port: 3000 })
} catch (error) {
  await app.close()
  throw error
}
console.info('Swagger UI ' + base + '/swagger/  |  Login JSON in .local/swagger-login.json')
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    await app.close()
    compose('stop')
  })

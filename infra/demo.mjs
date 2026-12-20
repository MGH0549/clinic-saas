import { seedPlatform } from './platform.mjs'
import { initializeStorage, defender } from './local-storage.mjs'
import { scan } from '../packages/core/files/index.ts'
import { runExport, runImport } from '../packages/core/imports/index.ts'
import { expire } from '../packages/core/scheduling/index.ts'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { DateTime } from 'luxon'
import { build } from '../apps/api/src/container.ts'
import { connect, sql, one, withClinic } from '../packages/db/index.ts'
import { migrate } from '../packages/db/migrate.ts'
import { provision } from '../packages/core/clinics/index.ts'
import { save, counter } from '../packages/core/audit/index.ts'
import { normalize } from '../packages/core/patients/index.ts'
import { config } from '../packages/shared/index.ts'
import { serve } from './web.mjs'
mkdirSync('.local', { recursive: true })
const testing = process.env.CLINIC_E2E === '1'
const dbPort = testing ? '55433' : '55434',
  redisPort = testing ? '56380' : '56381'
const file = testing ? '.local/web-demo.json' : '.local/clinic-demo.json'
if (!existsSync(file))
  writeFileSync(
    file,
    JSON.stringify(Array.from({ length: 5 }, () => randomBytes(32).toString('hex'))),
    { flag: 'wx', mode: 0o600 },
  )
const [DEMO_OWNER, DEMO_API, DEMO_WORKER, password, jwt] = JSON.parse(readFileSync(file, 'utf8'))
const storageFile = testing ? '.local/test-storage.key' : '.local/demo-storage.key'
if (!existsSync(storageFile))
  writeFileSync(storageFile, randomBytes(24).toString('hex'), { flag: 'wx', mode: 0o600 })
const port = testing ? '59001' : '59002'
Object.assign(process.env, {
  STORAGE_PORT: port,
  FILE_ORIGIN: 'http://127.0.0.1:' + port,
  S3_ENDPOINT: 'http://127.0.0.1:' + port,
  S3_ACCESS_KEY: 'clinic-demo',
  S3_SECRET_KEY: readFileSync(storageFile, 'utf8'),
  S3_REGION: 'us-east-1',
  S3_BUCKET: 'private-clinic',
})
execFileSync(
  'docker',
  [
    'compose',
    '-p',
    testing ? 'clinic-web' : 'clinic-web-demo',
    '-f',
    'infra/swagger.yml',
    '-f',
    'infra/storage.yml',
    'up',
    '--wait',
    '-d',
  ],
  {
    env: {
      ...process.env,
      DEMO_OWNER,
      DEMO_API,
      DEMO_WORKER,
      DEMO_PG_PORT: dbPort,
      DEMO_REDIS_PORT: redisPort,
    },
    stdio: 'inherit',
  },
)
const owner = 'postgres://app_owner:' + DEMO_OWNER + '@127.0.0.1:' + dbPort + '/clinic'
const email = 'demo@example.test'
await initializeStorage()
await migrate(owner)
const db = connect(owner)
let clinicId, platformEnv
try {
  const clinic = () => one(db, sql`select id from clinics where slug='demo'`)
  if (!(await clinic())) {
    Object.assign(process.env, {
      DATABASE_URL_MIGRATE: owner,
      CLINIC_NAME: 'عيادة د. سارة للأسنان',
      CLINIC_SLUG: 'demo',
      ADMIN_EMAIL: email,
      ADMIN_PASSWORD: password,
    })
    await provision()
    delete process.env.ADMIN_PASSWORD
    delete process.env.DATABASE_URL_MIGRATE
  }
  clinicId = (await clinic()).id
  await withClinic(db, clinicId, async (tx) => {
    if (await one(tx, sql`select id from doctors limit 1`)) return
    await save(
      tx,
      'clinics',
      { address: 'القاهرة · مدينة نصر', phone: '+201000000000', settings: { any_doctor: true } },
      clinicId,
    )
    const doctors = [],
      services = []
    for (const [display_name, specialty] of [
      ['د. سارة عادل', 'أسنان'],
      ['د. أحمد سمير', 'تقويم الأسنان'],
      ['د. ليلى حسن', 'أسنان'],
    ]) {
      const { id } = await save(tx, 'doctors', { display_name, specialty })
      doctors.push(id)
      for (let weekday = 0; weekday <= 6; weekday++)
        await save(tx, 'doctor_schedules', {
          doctor_id: id,
          weekday,
          start_time: '09:00',
          end_time: '21:00',
        })
    }
    for (const [name_ar, name_en, duration_minutes, price_cents] of [
      ['كشف', 'Consultation', 30, 25000],
      ['تنظيف', 'Cleaning', 45, 40000],
      ['استشارة تقويم', 'Orthodontics', 30, 20000],
    ]) {
      const { id } = await save(tx, 'services', { name_ar, name_en, duration_minutes, price_cents })
      services.push(id)
      for (const doctor_id of doctors)
        await save(tx, 'service_doctors', { doctor_id, service_id: id })
    }
    const day = DateTime.now().setZone('Africa/Cairo').startOf('day')
    const names = [
      'منى أحمد إبراهيم',
      'كريم حسن',
      'هدى علي',
      'يوسف سمير',
      'رنا محمود',
      'سمير فؤاد',
      'نادين طارق',
      'عمرو سعيد',
      'إلهام يحيى',
      'سلمى ماجد',
      'ياسمين عادل',
      'ملك رضا',
    ]
    for (const [i, full_name] of names.entries()) {
      const { id: patient_id } = await save(tx, 'patients', {
        full_name,
        name_normalized: normalize(full_name),
        phone_e164: '+2010000000' + String(i).padStart(2, '0'),
        birth_date: '1992-03-01',
      })
      const start = day.plus({
        minutes: 540 + [0, 30, 90, 120, 210, 30, 90, 150, 240, 0, 90, 180][i],
      })
      const status = [
        'confirmed',
        'arrived',
        'booked',
        'in_visit',
        'booked',
        'confirmed',
        'completed',
        'booked',
        'cancelled',
        'completed',
        'booked',
        'arrived',
      ][i]
      const row = await save(tx, 'appointments', {
        patient_id,
        doctor_id: doctors[i < 5 ? 0 : i < 9 ? 1 : 2],
        service_id: services[i % 3],
        starts_at: start.toJSDate(),
        ends_at: start.plus({ minutes: i % 3 === 1 ? 45 : 30 }).toJSDate(),
        status,
        source: i % 2 ? 'online' : 'reception',
      })
      await save(tx, 'appointment_status_history', { appointment_id: row.id, to_status: status })
      if (['arrived', 'in_visit', 'completed'].includes(status))
        await save(tx, 'queue_tickets', {
          patient_id,
          appointment_id: row.id,
          ticket_number: await counter(tx, 'queue:' + day.toISODate()),
          business_date: day.toISODate(),
          status: status === 'arrived' ? 'waiting' : status === 'completed' ? 'done' : 'in_visit',
          counter: 'غرفة 1',
        })
    }
  })
  platformEnv = await seedPlatform(db, testing, clinicId, dbPort)
} finally {
  await db.destroy()
}
Object.assign(process.env, {
  API_ORIGIN: 'http://127.0.0.1:4300',
  DASHBOARD_BASE: 'http://localhost:4200',
  PUBLIC_BASE: 'http://localhost:4201',
  WEB_BIND: '127.0.0.1',
  OWNER_APP_BASE_URL: 'http://localhost:4203',
  MARKETING_BASE: 'http://localhost:4202',
  PLATFORM_NOTIFY_URL: '',
})
const app = await build(
  config.parse({
    ...platformEnv,
    WHATSAPP_MODE: testing ? 'cloud' : 'qr_demo',
    NODE_ENV: testing ? 'test' : 'development',
    DATABASE_URL: 'postgres://app_user:' + DEMO_API + '@127.0.0.1:' + dbPort + '/clinic',
    REDIS_URL: 'redis://127.0.0.1:' + redisPort,
    JWT_ACCESS_SECRET: jwt,
    APP_BASE_URL: process.env.DASHBOARD_BASE,
    PUBLIC_BOOKING_BASE_URL: process.env.PUBLIC_BASE,
    LOG_LEVEL: 'silent',
  }),
  async (data) =>
    writeFileSync(
      testing ? '.local/test-inbox.json' : '.local/demo-inbox.json',
      JSON.stringify(data, null, 2),
      { mode: 0o600 },
    ),
)
await app.listen({ host: '127.0.0.1', port: 4300 })
// The optional linked-device sender is managed separately by the API.
const worker = connect('postgres://app_worker:' + DEMO_WORKER + '@127.0.0.1:' + dbPort + '/clinic')
let scanning = false
const scans = setInterval(async () => {
  if (scanning) return
  scanning = true
  try {
    await withClinic(worker, clinicId, (tx) =>
      scan(tx, process.platform === 'win32' ? defender : undefined),
    )
  } catch {
    console.error('Scan unavailable. Files remain quarantined.')
  } finally {
    scanning = false
  }
}, 4000)
const jobs = setInterval(
  () =>
    withClinic(worker, clinicId, async (tx) => {
      await expire(tx)
      const job = await one(
        tx,
        sql`select id,kind,data from jobs where kind in ('import','export') and status='pending' for update skip locked limit 1`,
      )
      if (job?.kind === 'import') await runImport(tx, job.id, job.data)
      if (job?.kind === 'export') await runExport(tx, job.id, clinicId)
    }).catch(() => console.error('Demo worker unavailable')),
  1500,
)
if (!testing)
  writeFileSync(
    '.local/web-swagger-login.json',
    JSON.stringify({ email, password, clinicId }, null, 2),
    { mode: 0o600 },
  )
if (!testing)
  console.info(
    'http://127.0.0.1:4300/swagger/  |  Demo login JSON in .local/web-swagger-login.json',
  )
const servers = await serve({ login: JSON.stringify({ email, password, clinicId }), clinicId })
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    clearInterval(scans)
    clearInterval(jobs)
    await worker.destroy()
    servers.forEach((s) => s.close())
    await app.close()
  })

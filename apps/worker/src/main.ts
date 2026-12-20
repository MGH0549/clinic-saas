import { retention } from './retention.ts'
import { existsSync } from 'node:fs'
import { Queue, Worker } from 'bullmq'
import { z } from 'zod'
import { connect, sql, one, rows, withClinic } from '../../../packages/db/index.ts'
import { config } from '../../../packages/shared/index.ts'
import { expire, offer, type Appointment } from '../../../packages/core/scheduling/index.ts'
import {
  deliver,
  receive,
  WhatsAppCloudProvider,
  SmsProvider,
  type Event,
} from '../../../packages/core/messaging/index.ts'
import { runImport, runExport, type Line } from '../../../packages/core/imports/index.ts'
import { scan } from '../../../packages/core/files/index.ts'
import { save } from '../../../packages/core/audit/index.ts'
if (existsSync('.env')) process.loadEnvFile()
const env = config.parse({
  ...process.env,
  DATABASE_URL: z.url().parse(process.env.DATABASE_URL_WORKER),
})
const db = connect(env.DATABASE_URL),
  key = env.JWT_ACCESS_SECRET
const connection = { url: env.REDIS_URL, maxRetriesPerRequest: null }
const wa = new WhatsAppCloudProvider(),
  sms = new SmsProvider()
const queues = ['urgent', 'bulk', 'reports'].map((name) => new Queue(name, { connection }))
const workers = queues.map(
  (q) =>
    new Worker<{ cid: string; id: string }>(
      q.name,
      async ({ data: { cid, id } }) => {
        await withClinic(db, cid, async (tx) => {
          if (q.name !== 'reports') {
            if (
              env.WHATSAPP_MODE !== 'cloud' &&
              (await one(
                tx,
                sql`select id from scheduled_messages where id=${id} and channel='whatsapp'`,
              ))
            )
              return
            await deliver(tx, id, key, env.PUBLIC_BOOKING_BASE_URL, wa, sms)
            return
          }
          const job = await one<{ kind: string; data: Event & { lines: Line[] } }>(
            tx,
            sql`select * from jobs where id=${id} and status='pending' for update skip locked`,
          )
          if (!job) return
          if (job.kind === 'import') return runImport(tx, id, job.data)
          if (job.kind === 'export') return runExport(tx, id, cid)
          if (job.kind === 'inbound') await receive(tx, job.data, key)
          await save(tx, 'jobs', { status: 'done' }, id)
        })
      },
      { connection, limiter: { max: 10, duration: 1000 } },
    ),
)
for (const queue of queues) queue.on('error', () => console.error('QUEUE_UNAVAILABLE'))
for (const service of workers) service.on('error', () => console.error('QUEUE_UNAVAILABLE'))
const options = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 10000 },
  removeOnComplete: true,
  removeOnFail: true,
}
async function tick() {
  const clinics = await rows<{ cid: string }>(db, sql`select due_clinics() cid`)
  for (const { cid } of clinics) {
    const tasks = await withClinic(db, cid, async (tx) => {
      await expire(tx)
      const expired = await rows<Appointment>(
        tx,
        sql`with e as (update waitlist_entries set status='expired' where status='offered' and offer_expires_at<=now() returning appointment_id) select a.* from appointments a join e on e.appointment_id=a.id`,
      )
      for (const a of expired) await offer(tx, a, key)
      return rows<{ id: string }>(
        tx,
        sql`select id from jobs where status='pending' order by created_at limit 100`,
      )
    })
    for (const { id } of tasks) await queues[2].add('job', { cid, id }, { ...options, jobId: id })
    await withClinic(db, cid, scan).catch(() => console.error('SCAN_UNAVAILABLE'))
  }
  const due = await rows<{ clinic_id: string; id: string }>(
    db,
    sql`select clinic_id,id from scheduled_messages where (${env.WHATSAPP_MODE === 'cloud'} or channel<>'whatsapp') and ((status='pending' and send_at<=now()) or (status='processing' and updated_at<now()-interval '5 minutes')) order by send_at limit 200`,
  )
  for (const { id, clinic_id: cid } of due) {
    const m = await withClinic(db, cid, (tx) =>
      one<{ template_key: string }>(
        tx,
        sql`update scheduled_messages set status='processing' where id in (select id from scheduled_messages where id=${id} and (${env.WHATSAPP_MODE === 'cloud'} or channel<>'whatsapp') and ((status='pending' and send_at<=now()) or (status='processing' and updated_at<now()-interval '5 minutes')) for update skip locked) returning template_key`,
      ),
    )
    if (m)
      await queues[m.template_key.includes('reminder') ? 1 : 0].add(
        'send',
        { cid, id },
        { ...options, jobId: id },
      )
  }
}
let busy = false
async function poll() {
  if (busy) return
  busy = true
  try {
    await tick()
    if (process.env.PLATFORM_RETENTION_ENABLED === 'true') await retention(db)
  } catch {
    console.error('POLL_FAILED')
  } finally {
    busy = false
  }
}
const timer = setInterval(poll, env.NODE_ENV === 'test' ? 500 : 30000)
void poll()
for (const signal of ['SIGTERM', 'SIGINT'])
  process.once(signal, async () => {
    clearInterval(timer)
    await Promise.all(workers.map((w) => w.close()))
    await Promise.all(queues.map((q) => q.close()))
    await db.destroy()
  })

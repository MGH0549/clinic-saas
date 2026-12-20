import { existsSync } from 'node:fs'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import QRCode from 'qrcode'
import type { Client } from 'whatsapp-web.js'
import { one, sql, withClinic, type DB, type Tx } from '../../../packages/db/index.ts'
import { check, type Config } from '../../../packages/shared/index.ts'
import { phone } from '../../../packages/core/patients/index.ts'
import { deliver, receive, type MessageProvider } from '../../../packages/core/messaging/index.ts'
import type { Register } from './container.ts'

export function textFor(key: string, vars: string[], lang: string) {
  const [, clinic, , date, time, link] = vars
  const ar = lang === 'ar'
  const title =
    key === 'appointment_confirmation'
      ? ar
        ? 'تم حجز موعدك'
        : 'Your appointment is booked'
      : key === 'appointment_cancelled'
        ? ar
          ? 'تم إلغاء موعدك'
          : 'Your appointment was cancelled'
        : key === 'waitlist_offer'
          ? ar
            ? 'موعد متاح من قائمة الانتظار'
            : 'A waiting list slot is available'
          : key.startsWith('appointment_reminder_')
            ? ar
              ? 'تذكير بموعدك'
              : 'Appointment reminder'
            : ''
  check(title, 'INVALID_REQUEST')
  const liveLink = link.startsWith('https://') && /\/(appointments|waitlist-offers)\//.test(link)
  return [
    clinic,
    title,
    date + ' · ' + time,
    liveLink ? link : '',
    ar
      ? 'لإيقاف الرسائل، رد على هذه الرسالة بكلمة توقف.'
      : 'Reply to this message with STOP to opt out.',
  ]
    .filter(Boolean)
    .join('\n')
}
type Device = {
  client: Client
  state: string
  qr?: string
  number?: string
  target?: string
  since?: Date
  lastTest?: number
  busy?: boolean
  revision: number
  expires?: NodeJS.Timeout
  owner: string
  sent: number
  failed: number
}
function chromePath() {
  return [
    process.env.WHATSAPP_CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find((x) => x && existsSync(x))
}
async function bounded<T>(p: Promise<T>, ms = 25000) {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('DEVICE_TIMEOUT')), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
async function shut(d: Device) {
  const linked = d.state === 'waReady'
  d.state = 'waClosed'
  d.qr = undefined
  d.since = undefined
  d.revision++
  clearTimeout(d.expires)
  if (linked) await bounded(d.client.logout(), 6000).catch(() => {})
  await d.client.destroy().catch(() => {})
}

export async function sendNext(
  tx: Tx,
  since: Date,
  target: string | undefined,
  key: string,
  base: string,
  provider: MessageProvider,
) {
  const m = await one<{ id: string }>(
    tx,
    sql`update scheduled_messages set status='processing' where id=(
 select m.id from scheduled_messages m join patients p on p.id=m.patient_id
 where m.status='pending' and m.channel='whatsapp' and m.send_at<=now() and m.created_at>${since}
 and p.deleted_at is null and (${target ?? null}::text is null or p.phone_e164=${target ?? null})
 order by m.send_at limit 1 for update of m skip locked) returning id`,
  )
  if (!m) return
  await deliver(tx, m.id, key, base, provider, {
    send: async () => {
      throw Error('SMS_DISABLED')
    },
  })
  return (await one(tx, sql`select status from scheduled_messages where id=${m.id}`))?.status
}

export function linkedRoutes(app: FastifyInstance, db: DB, env: Config, r: Register) {
  const demo = env.WHATSAPP_MODE === 'qr_demo',
    enabled = env.WHATSAPP_MODE !== 'cloud'
  const devices = new Map<string, Device>()
  const failures = new Set<string>()
  const key = env.JWT_ACCESS_SECRET
  async function remove(cid: string, d: Device, fail = false) {
    if (devices.get(cid) !== d) return
    devices.delete(cid)
    if (fail) failures.add(cid)
    await shut(d)
  }
  async function start(cid: string, owner: string) {
    check(enabled, 'FORBIDDEN', 403)
    const executablePath = chromePath()
    check(executablePath, 'WA_CHROME', 503)
    const { default: Web } = await import('whatsapp-web.js')
    if (devices.has(cid)) return
    failures.delete(cid)
    const client = new Web.Client({
      puppeteer: { headless: true, executablePath, pipe: true },
      webVersionCache: { type: 'none' },
      qrMaxRetries: 6,
    })
    const d: Device = { client, state: 'waStarting', revision: 0, owner, sent: 0, failed: 0 }
    devices.set(cid, d)
    const current = () => devices.get(cid) === d
    const fail = () => void remove(cid, d, true)
    d.expires = setTimeout(fail, 180000)
    client.on('qr', (raw) => {
      if (!current()) return
      const rev = ++d.revision
      QRCode.toDataURL(raw, { width: 320, margin: 4 })
        .then((url) => {
          if (current() && rev === d.revision) {
            d.qr = url
            d.state = 'waScan'
          }
        })
        .catch(fail)
    })
    client.on('authenticated', () => {
      if (current()) {
        d.revision++
        d.state = 'waStarting'
        d.qr = undefined
      }
    })
    client.on('ready', () => {
      if (!current()) return
      clearTimeout(d.expires)
      d.number = client.info.wid.user
      d.state = 'waReady'
      d.qr = undefined
      d.revision++
    })
    client.on('auth_failure', fail)
    client.on('disconnected', fail)
    client.on('message_ack', (m, ack) => {
      if (!current() || !m.fromMe || ![2, 3].includes(ack)) return
      void withClinic(db, cid, (tx) =>
        receive(
          tx,
          { ref: m.id._serialized, event: 'ack', action: ack === 2 ? 'delivered' : 'read' },
          key,
        ),
      ).catch(() => {})
    })
    client.on('message', (m) => {
      if (
        !current() ||
        m.fromMe ||
        !m.hasQuotedMsg ||
        !m.from.endsWith('@c.us') ||
        !['stop', 'توقف'].includes(m.body?.trim().toLowerCase())
      )
        return
      void m
        .getQuotedMessage()
        .then((q) => {
          if (current() && q.fromMe)
            return withClinic(db, cid, (tx) =>
              receive(
                tx,
                {
                  ref: q.id._serialized,
                  event: m.id._serialized,
                  action: 'stop',
                  from: '+' + m.from.split('@')[0],
                },
                key,
              ),
            )
        })
        .catch(() => {})
    })
    void client
      .initialize()
      .then(() => {
        if (!current()) return client.destroy()
        client.pupBrowser?.once('disconnected', fail)
      })
      .catch(fail)
  }
  r('GET', '/whatsapp/status', 'admin', null, async ({ cid, a }) => {
    const d = devices.get(cid)
    const own = d?.owner === a.user_id
    return {
      state: !enabled
        ? 'waCloud'
        : d && !own
          ? 'waOther'
          : (d?.state ?? (failures.has(cid) ? 'waError' : 'waOff')),
      demo,
      qr: own ? d?.qr : undefined,
      number: d?.number ? '•••• ' + d.number.slice(-4) : undefined,
      sending: !!d?.since,
      target: d?.target ? '•••• ' + d.target.slice(-4) : undefined,
      sent: d?.sent ?? 0,
      failed: d?.failed ?? 0,
    }
  })
  r('POST', '/whatsapp/connect', 'admin', null, async ({ cid, a }) => {
    await start(cid, a.user_id)
  })
  r('POST', '/whatsapp/disconnect', 'admin', null, async ({ cid }) => {
    failures.delete(cid)
    const d = devices.get(cid)
    if (d) await remove(cid, d)
  })
  function ready(cid: string, owner: string) {
    const d = devices.get(cid)
    check(d && d.owner === owner && d.state === 'waReady', 'NOT_READY', 409)
    return d
  }
  r('POST', '/whatsapp/test', 'admin', null, async ({ cid, a }) => {
    const d = ready(cid, a.user_id)
    check(!d.lastTest || Date.now() - d.lastTest > 30000, 'RATE_LIMIT', 429)
    d.lastTest = Date.now()
    try {
      const m = await bounded(
        d.client.sendMessage(
          d.client.info.wid._serialized,
          'Clinic · رسالة اختبار واتساب · WhatsApp test',
          { sendSeen: false, linkPreview: false },
        ),
      )
      check(m?.id)
    } catch {
      check(false, 'WA_SEND_FAILED', 502)
    }
  })
  r(
    'POST',
    '/whatsapp/enable',
    'admin',
    z.object({ confirm: z.literal(true), phone: z.string().optional() }),
    async ({ cid, a, b, tx }) => {
      const d = ready(cid, a.user_id)
      const target = demo ? phone(b.phone || '') : undefined
      const row = await one<{ now: Date }>(tx, sql`select clock_timestamp() as now`)
      d.revision++
      d.target = target
      d.since = row!.now
    },
  )
  r('POST', '/whatsapp/pause', 'admin', null, async ({ cid }) => {
    const d = devices.get(cid)
    if (d) {
      d.revision++
      d.since = undefined
      d.target = undefined
    }
  })
  async function poll(cid: string, d: Device) {
    if (!d.since || d.busy || d.state !== 'waReady') return
    d.busy = true
    const rev = d.revision,
      target = d.target,
      since = d.since
    try {
      const status = await withClinic(db, cid, (tx) =>
        sendNext(tx, since, target, key, env.PUBLIC_BOOKING_BASE_URL, {
          linkedDevice: true,
          send: async (name, to, vars, locale) => {
            check(!target || to === target)
            const number = await bounded(d.client.getNumberId(to.replace(/^\+/, '')))
            check(number && d.revision === rev && devices.get(cid) === d)
            const m = await bounded(
              d.client.sendMessage(number._serialized, textFor(name, vars, locale), {
                sendSeen: false,
                linkPreview: false,
              }),
            )
            return m.id._serialized
          },
        }),
      )
      if (status === 'sent') d.sent++
      if (status === 'failed') d.failed++
    } catch {
      d.failed++
      d.since = undefined
      app.log.warn('Linked message delivery paused')
    } finally {
      d.busy = false
    }
  }
  const timer = enabled
    ? setInterval(() => {
        for (const [cid, d] of devices) void poll(cid, d)
      }, 5000)
    : undefined
  app.addHook('onClose', async () => {
    clearInterval(timer)
    await Promise.all([...devices].map(([c, d]) => remove(c, d)))
  })
}

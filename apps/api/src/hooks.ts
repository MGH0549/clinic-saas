import { z } from 'zod'
import type { FastifyInstance } from 'fastify'
import { sql, one, rows, withClinic, type DB } from '../../../packages/db/index.ts'
import { check, label } from '../../../packages/shared/index.ts'
import { signed, type Event } from '../../../packages/core/messaging/index.ts'
import { page, type Register } from './container.ts'
const payload = z.object({
  entry: z.array(
    z.object({
      changes: z.array(
        z.object({
          value: z.object({
            metadata: z.object({ phone_number_id: label }),
            statuses: z.array(z.object({ id: label, status: label })).optional(),
            messages: z
              .array(
                z.object({
                  id: label,
                  from: z.string().regex(/^\d+$/),
                  context: z.object({ id: label }).optional(),
                  button: z.object({ payload: label }).optional(),
                  text: z.object({ body: z.string() }).optional(),
                }),
              )
              .optional(),
          }),
        }),
      ),
    }),
  ),
})
export function hooks(app: FastifyInstance, db: DB, r: Register) {
  r('GET', '/messages/log', 'staff', page, async ({ tx, b }) => ({
    outbound: await rows(
      tx,
      sql`select * from outbound_messages order by sent_at desc limit ${b.limit}`,
    ),
    inbound: await rows(
      tx,
      sql`select * from inbound_messages order by received_at desc limit ${b.limit}`,
    ),
  }))
  r('GET', '/message-templates', 'admin', null, ({ tx }) =>
    rows(tx, sql`select * from message_templates`),
  )
  r(
    'PUT',
    '/message-templates',
    'admin',
    z.object({
      key: z
        .enum([
          'appointment_confirmation',
          'appointment_reminder_now',
          'appointment_cancelled',
          'waitlist_offer',
        ])
        .or(z.string().regex(/^appointment_reminder_([1-9]|[1-9][0-9]|1[0-5][0-9]|16[0-8])h$/)),
      channel: z.enum(['whatsapp', 'sms']),
      language: z.enum(['ar', 'en']),
      provider_template_name: label,
    }),
    ({ tx, b }) =>
      one(
        tx,
        sql`insert into message_templates(key,channel,language,provider_template_name,status) values(${b.key},${b.channel},${b.language},${b.provider_template_name},'approved') on conflict(clinic_id,key,channel,language) do update set provider_template_name=excluded.provider_template_name returning *`,
      ),
  )
  async function enqueue(cid: string, e: Event) {
    await withClinic(db, cid, (tx) =>
      sql`insert into jobs(kind,data) values('inbound',${e}) on conflict do nothing`.execute(tx),
    )
  }
  app.register(async (sub) => {
    sub.removeContentTypeParser('application/json')
    sub.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
      if (
        !signed(
          body as Buffer,
          req.headers['x-hub-signature-256'],
          req.routeOptions.url === '/webhooks/sms'
            ? process.env.SMS_WEBHOOK_SECRET
            : process.env.WHATSAPP_APP_SECRET,
        )
      )
        return done(Object.assign(new Error('SIGNATURE'), { statusCode: 401 }))
      try {
        done(null, JSON.parse(body.toString()))
      } catch {
        done(Object.assign(new Error('INVALID'), { statusCode: 400 }))
      }
    })
    const receipt = z.object({ id: label, status: z.enum(['sent', 'delivered', 'failed']) })
    sub.post('/webhooks/sms', { schema: { body: receipt } }, async (req) => {
      const b = receipt.parse(req.body)
      const c = await one<{ id: string }>(db, sql`select message_clinic(${b.id}) id`)
      if (c?.id)
        await withClinic(db, c.id, async (tx) => {
          if (
            await one(
              tx,
              sql`select id from outbound_messages where channel='sms' and provider_message_id=${b.id}`,
            )
          )
            await sql`insert into jobs(kind,data) values('inbound',${{ event: 'sms:' + b.id + ':' + b.status, ref: b.id, action: b.status }}) on conflict do nothing`.execute(
              tx,
            )
        })
      return { ok: true }
    })
    const path = '/webhooks/whatsapp'
    sub.get(path, async (req) => {
      const q = req.query as Record<string, string>
      check(
        process.env.WHATSAPP_VERIFY_TOKEN &&
          q['hub.mode'] === 'subscribe' &&
          q['hub.verify_token'] === process.env.WHATSAPP_VERIFY_TOKEN,
        'UNAUTHORIZED',
        401,
      )
      return q['hub.challenge']
    })
    sub.post(path, { schema: { body: payload } }, async (req) => {
      for (const entry of payload.parse(req.body).entry)
        for (const { value: v } of entry.changes) {
          check(
            v.metadata.phone_number_id === process.env.WHATSAPP_PHONE_NUMBER_ID,
            'UNAUTHORIZED',
            401,
          )
          for (const s of v.statuses ?? []) {
            const c = await one<{ id: string }>(db, sql`select message_clinic(${s.id}) id`)
            if (c?.id && ['sent', 'read', 'delivered', 'failed'].includes(s.status))
              await enqueue(c.id, { ref: s.id, event: s.id + ':' + s.status, action: s.status })
          }
          for (const m of v.messages ?? []) {
            const from = '+' + m.from,
              [button, fallback] = m.button?.payload.split('|') ?? []
            const stop = ['stop', 'إيقاف'].includes(m.text?.body.trim().toLowerCase() ?? '')
            const contacts = await rows<{ tenant: string; ref: string }>(
              db,
              sql`select * from recent_contact(${from})`,
            )
            for (const c of contacts) {
              let ref = m.context?.id
              if (!ref && fallback && z.uuid().safeParse(fallback).success)
                ref = await withClinic(
                  db,
                  c.tenant,
                  async (tx) =>
                    (
                      await one<{ ref: string }>(
                        tx,
                        sql`select o.provider_message_id ref from outbound_messages o join scheduled_messages s on s.appointment_id=o.appointment_id and s.template_key=o.template_key where s.id=${fallback} limit 1`,
                      )
                    )?.ref,
                )
              if (
                !stop &&
                ref &&
                (await one(db, sql`select message_clinic(${ref}) id`))?.id !== c.tenant
              )
                continue
              if (!stop && !ref && contacts.length > 1) continue
              await enqueue(c.tenant, {
                from,
                ref: stop ? c.ref : (ref ?? c.ref),
                event: m.id,
                action: stop
                  ? 'stop'
                  : ref && button === 'Confirm'
                    ? 'confirmed'
                    : ref && button === 'Cancel'
                      ? 'cancelled'
                      : 'replied',
              })
            }
          }
        }
      return { ok: true }
    })
  })
}

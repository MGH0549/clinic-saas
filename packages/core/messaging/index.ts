import { createHmac, timingSafeEqual } from 'node:crypto'
import { DateTime } from 'luxon'
import { sql, one, type Tx } from '../../db/index.ts'
import { check } from '../../shared/index.ts'
import { save, record } from '../audit/index.ts'
import { open } from '../identity/index.ts'
import { transition } from '../scheduling/index.ts'
export function signed(raw: Buffer, signature: unknown, secret?: string) {
  if (!secret || typeof signature !== 'string') return false
  const expected = Buffer.from('sha256=' + createHmac('sha256', secret).update(raw).digest('hex')),
    actual = Buffer.from(signature)
  return actual.length === expected.length && timingSafeEqual(expected, actual)
}
export interface MessageProvider {
  readonly linkedDevice?: boolean
  send(template: string, to: string, vars: string[], lang: string, ref: string): Promise<string>
}
export class WhatsAppCloudProvider implements MessageProvider {
  async send(name: string, to: string, vars: string[], lang: string, ref: string) {
    const e = process.env
    check(e.WHATSAPP_ACCESS_TOKEN && e.WHATSAPP_GRAPH_VERSION && e.WHATSAPP_PHONE_NUMBER_ID)
    const buttons = ref
      ? ['Confirm', 'Cancel'].map((action, index) => ({
          type: 'button',
          sub_type: 'quick_reply',
          index: String(index),
          parameters: [{ type: 'payload', payload: action + '|' + ref }],
        }))
      : []
    const response = await fetch(
      'https://graph.facebook.com/' +
        e.WHATSAPP_GRAPH_VERSION +
        '/' +
        e.WHATSAPP_PHONE_NUMBER_ID +
        '/messages',
      {
        method: 'POST',
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: 'Bearer ' + e.WHATSAPP_ACCESS_TOKEN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to,
          type: 'template',
          template: {
            name,
            language: { code: lang },
            components: [
              { type: 'body', parameters: vars.map((text) => ({ type: 'text', text })) },
              ...buttons,
            ],
          },
        }),
      },
    )
    check(response.ok, 'PROVIDER_FAILED')
    return ((await response.json()) as { messages: { id: string }[] }).messages[0].id
  }
}
export class SmsProvider implements MessageProvider {
  async send(template: string, to: string, vars: string[], lang: string) {
    const e = process.env
    check(e.SMS_PROVIDER?.startsWith('https://') && e.SMS_API_KEY)
    const res = await fetch(e.SMS_PROVIDER!, {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bearer ' + e.SMS_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sender: e.SMS_SENDER_ID, to, template, vars, lang }),
    })
    check(res.ok, 'PROVIDER_FAILED')
    return ((await res.json()) as { id: string }).id
  }
}
type Message = {
  patient_id: string
  appointment_id: string
  template_key: string
  link_enc: string
  timezone: string
  locale: string
  clinic: string
  doctor: string
  full_name: string
  phone_e164: string
  starts_at: Date
  channel: string
  attempts: number
  settings: { quiet_start?: number; quiet_end?: number }
}
export async function deliver(
  tx: Tx,
  id: string,
  key: string,
  base: string,
  wa: MessageProvider,
  sms: MessageProvider,
) {
  const m = await one<Message>(
    tx,
    sql`select m.*,p.phone_e164,p.full_name,c.name clinic,c.locale,c.settings,c.timezone,d.display_name doctor,a.starts_at from scheduled_messages m join appointments a on a.id=m.appointment_id join patients p on p.id=m.patient_id join clinics c on c.id=m.clinic_id join doctors d on d.id=a.doctor_id where m.id=${id} and m.status='processing' for update of m`,
  )
  if (!m) return
  const cancel = () => save(tx, 'scheduled_messages', { status: 'cancelled', link_enc: null }, id)
  if (
    await one(
      tx,
      sql`select id from consents where patient_id=${m.patient_id} and channel=${m.channel} and opted_out_at is not null`,
    )
  )
    return cancel()
  if (
    !(
      await one(
        tx,
        sql`select platform.message_permitted(${m.template_key.includes('reminder')}) ok`,
      )
    )?.ok
  )
    return cancel()
  const now = DateTime.now().setZone(m.timezone),
    at = DateTime.fromJSDate(m.starts_at, { zone: m.timezone })
  if (at <= now && m.template_key !== 'appointment_cancelled') return cancel()
  if (
    m.template_key === 'waitlist_offer' &&
    !(await one(
      tx,
      sql`select id from waitlist_entries where patient_id=${m.patient_id} and appointment_id=${m.appointment_id} and status='offered' and offer_expires_at>now()`,
    ))
  )
    return cancel()
  const start = m.settings.quiet_start ?? 22,
    end = m.settings.quiet_end ?? 8
  if (
    m.template_key !== 'appointment_confirmation' &&
    (start > end ? now.hour >= start || now.hour < end : now.hour >= start && now.hour < end)
  ) {
    return save(
      tx,
      'scheduled_messages',
      { status: 'pending', send_at: now.plus({ minutes: 15 }).toJSDate() },
      id,
    )
  }
  const linked = m.channel === 'whatsapp' && wa.linkedDevice
  const template = linked
    ? { provider_template_name: m.template_key }
    : await one<{ provider_template_name: string }>(
        tx,
        sql`select provider_template_name from message_templates where channel=${m.channel} and key=${m.template_key} and language=${m.locale} and status='approved'`,
      )
  const link = m.link_enc
    ? base +
      (m.template_key === 'waitlist_offer' ? '/waitlist-offers/' : '/appointments/') +
      open(key, m.link_enc)
    : base
  try {
    check(template)
    const provider_message_id = await (m.channel === 'sms' ? sms : wa).send(
      template.provider_template_name,
      m.phone_e164,
      [
        m.full_name.split(' ')[0],
        m.clinic,
        m.doctor,
        at.toFormat('yyyy-MM-dd'),
        at.toFormat('HH:mm'),
        link,
      ],
      m.locale,
      m.template_key.includes('reminder') ? id : '',
    )
    check(provider_message_id)
    await save(tx, 'outbound_messages', {
      patient_id: m.patient_id,
      appointment_id: m.appointment_id,
      channel: m.channel,
      provider_message_id,
      template_key: m.template_key,
      status: 'sent',
    })
    await save(tx, 'scheduled_messages', { status: 'sent', link_enc: null }, id)
  } catch {
    // A linked-device timeout may already have delivered the message. Never replay it.
    if (linked)
      return save(
        tx,
        'scheduled_messages',
        { status: 'failed', attempts: m.attempts + 1, last_error: 'DEVICE_SEND_FAILED' },
        id,
      )
    const attempts = m.attempts + 1,
      fallback =
        attempts >= 5 && m.channel === 'whatsapp' && /confirmation|reminder/.test(m.template_key)
    await save(
      tx,
      'scheduled_messages',
      {
        attempts: fallback ? 0 : attempts,
        channel: fallback ? 'sms' : m.channel,
        status: attempts >= 5 && !fallback ? 'failed' : 'pending',
        last_error: 'DELIVERY_FAILED',
        send_at: new Date(Date.now() + 10000 * 2 ** attempts),
      },
      id,
    )
  }
}
export type Event = { ref: string; event: string; action: string; from?: string }
export async function receive(tx: Tx, e: Event, key: string) {
  const row = await one<{
    patient_id: string
    appointment_id: string
    status: string
    phone_e164: string
  }>(
    tx,
    sql`select o.patient_id,o.appointment_id,a.status,p.phone_e164 from outbound_messages o join appointments a on a.id=o.appointment_id join patients p on p.id=o.patient_id where provider_message_id=${e.ref} for update of a`,
  )
  if (!row) return
  if (!e.from) {
    await sql`update outbound_messages set status=${e.action},delivered_at=case when ${e.action}='delivered' then now() else delivered_at end,read_at=case when ${e.action}='read' then now() else read_at end where provider_message_id=${e.ref} and status!='read' and not(status='delivered' and ${e.action}='sent')`.execute(
      tx,
    )
    return
  }
  if (e.from !== row.phone_e164) return
  const fresh = await one(
    tx,
    sql`insert into inbound_messages(patient_id,channel,provider_message_id,context_message_id,type,payload_summary) values(${row.patient_id},'whatsapp',${e.event},${e.ref},'reply',${e.action}) on conflict do nothing returning id`,
  )
  if (!fresh) return
  if (e.action === 'stop')
    await sql`insert into consents(patient_id,channel,opted_out_at,source) select id,'whatsapp',now(),'reply' from patients where phone_e164=${e.from} on conflict(clinic_id,patient_id,channel) do update set opted_out_at=now()`.execute(
      tx,
    )
  if (
    (e.action === 'confirmed' && row.status === 'booked') ||
    (e.action === 'cancelled' && ['booked', 'confirmed'].includes(row.status))
  ) {
    await transition(tx, row.appointment_id, e.action, null, 'whatsapp', key)
    await record(tx, null, 'whatsapp.' + e.action, row.appointment_id)
  }
}
export { verification } from './otp.ts'

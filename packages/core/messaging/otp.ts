import { createHmac, timingSafeEqual } from 'node:crypto'
import { one, sql, type Tx } from '../../db/index.ts'
import { check } from '../../shared/index.ts'
import { hash } from '../identity/index.ts'
import { phone } from '../patients/index.ts'
type Proof = { holdId: string; holdSecret: string; patient: { phone: string }; code?: string }
export async function verification(tx: Tx, key: string, b: Proof, send = false) {
  const clinic = await one<{ enabled: boolean; locale: string }>(
    tx,
    sql`select (settings->>'whatsapp_otp')::boolean enabled, locale from clinics where id=app_clinic_id()`,
  )
  if (!clinic?.enabled) {
    check(!send, 'OTP_DISABLED', 409)
    return
  }
  check(
    await one(
      tx,
      sql`select id from appointments where id=${b.holdId} and hold_hash=${hash(b.holdSecret)} and status='held' and hold_expires_at>now()`,
    ),
    'HOLD_INVALID',
    409,
  )
  const to = phone(b.patient.phone)
  const code = String(
    createHmac('sha256', key)
      .update('otp:' + b.holdId + ':' + b.holdSecret + ':' + to)
      .digest()
      .readUInt32BE(0) % 1000000,
  ).padStart(6, '0')
  if (!send) {
    check(
      b.code && /^\d{6}$/.test(b.code) && timingSafeEqual(Buffer.from(b.code), Buffer.from(code)),
      'INVALID_OTP',
      403,
    )
    return
  }
  const e = process.env
  check(
    e.WHATSAPP_OTP_TEMPLATE &&
      e.WHATSAPP_GRAPH_VERSION &&
      e.WHATSAPP_PHONE_NUMBER_ID &&
      e.WHATSAPP_ACCESS_TOKEN,
    'OTP_UNAVAILABLE',
    503,
  )
  check(
    !(await one(
      tx,
      sql`select 1 from consents c join patients p on p.id=c.patient_id where p.phone_e164=${to} and c.channel='whatsapp' and opted_out_at is not null`,
    )),
    'OPTED_OUT',
    403,
  )
  const parameters = [{ type: 'text', text: code }]
  const result = await fetch(
    'https://graph.facebook.com/' +
      e.WHATSAPP_GRAPH_VERSION +
      '/' +
      e.WHATSAPP_PHONE_NUMBER_ID +
      '/messages',
    {
      method: 'POST',
      signal: AbortSignal.timeout(5000),
      headers: {
        Authorization: 'Bearer ' + e.WHATSAPP_ACCESS_TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: {
          name: e.WHATSAPP_OTP_TEMPLATE,
          language: { code: clinic.locale },
          components: [
            { type: 'body', parameters },
            { type: 'button', sub_type: 'url', index: '0', parameters },
          ],
        },
      }),
    },
  )
  check(result.ok, 'OTP_UNAVAILABLE', 503)
}

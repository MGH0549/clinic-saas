import { parsePhoneNumberFromString } from 'libphonenumber-js'
import { check } from '../../shared/index.ts'
import { sql, one, type Tx } from '../../db/index.ts'
import { save } from '../audit/index.ts'
export const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\u0640\u064b-\u065f\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .trim()
    .replace(/\s+/g, ' ')
export function phone(s: string) {
  const n = parsePhoneNumberFromString(s, { defaultCountry: 'EG', extract: false })
  check(n?.isValid(), 'INVALID_PHONE')
  return n!.number
}
export async function patient(tx: Tx, data: { name: string; phone: string }, limit?: number) {
  const name_normalized = normalize(data.name),
    phone_e164 = phone(data.phone)
  check(name_normalized)
  await sql`select pg_advisory_xact_lock(hashtext(app_clinic_id()::text||${phone_e164}))`.execute(
    tx,
  )
  if (limit)
    check(
      !(await one(
        tx,
        sql`select 1 from appointments a join patients p on a.patient_id=p.id where p.phone_e164=${phone_e164} and starts_at>now() and status in ('booked','confirmed') having count(*)>=${limit}`,
      )),
      'BOOKING_LIMIT',
      429,
    )
  return (
    (await one<{ id: string }>(
      tx,
      sql`select id from patients where phone_e164=${phone_e164} and name_normalized=${name_normalized} and deleted_at is null limit 1`,
    )) ?? (await save(tx, 'patients', { full_name: data.name, name_normalized, phone_e164 }))
  ).id
}

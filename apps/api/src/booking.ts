import { verification } from '../../../packages/core/messaging/index.ts'
import { z } from 'zod'
import { one, rows, sql, type Tx } from '../../../packages/db/index.ts'
import { check, id, label, time, date } from '../../../packages/shared/index.ts'
import { save } from '../../../packages/core/audit/index.ts'
import { patient } from '../../../packages/core/patients/index.ts'
import { hash } from '../../../packages/core/identity/index.ts'
import {
  book,
  remind,
  hold,
  own,
  slots,
  transition,
  type Appointment,
} from '../../../packages/core/scheduling/index.ts'
import { page, type Register } from './container.ts'
const pair = z.object({ doctorId: id, serviceId: id }),
  slot = pair.extend({ startsAt: time }),
  person = z.object({ name: label, phone: label }),
  reason = label.optional()
async function manage(tx: Tx, t: string) {
  const row = await one<Appointment>(
    tx,
    sql`select a.id,a.doctor_id,a.service_id,a.starts_at,a.ends_at,a.status,c.slug,c.name clinic,c.timezone,d.display_name doctor from appointments a join clinics c on c.id=a.clinic_id join doctors d on d.id=a.doctor_id where manage_token_hash=${hash(t)} and ends_at>now()`,
  )
  check(row, 'NOT_FOUND', 404)
  return row
}
export function booking(r: Register) {
  r('POST', '/appointments/:id/remind', 'billing', null, ({ tx, p }) => remind(tx, p.id))
  const base = '/public/clinics/:slug',
    link = '/public/appointments/:token',
    wait = '/public/waitlist-offers/:token'
  r(
    'POST',
    base + '/otp',
    'public',
    z.object({ holdId: id, holdSecret: label, patient: z.object({ phone: label }) }),
    ({ tx, key, b }) => verification(tx, key, b, true),
  )
  for (const pub of [true, false]) {
    r(
      'GET',
      (pub ? base : '') + '/availability',
      pub ? 'public' : 'calendar',
      pair.extend({ from: date, to: date }),
      async ({ tx, b, a }) => {
        await own(tx, a, b.doctorId)
        return slots(tx, b, !pub)
      },
    )
    r(
      'POST',
      (pub ? link : '/appointments/:id') + '/reschedule',
      pub ? 'public' : 'calendar',
      z.object({ startsAt: time }),
      async ({ tx, p, b, a, key }) => {
        const old = await transition(
          tx,
          pub ? (await manage(tx, p.token)).id : p.id,
          'cancelled',
          a,
          'rescheduled',
        )
        check(!pub || ['booked', 'confirmed'].includes(old.status))
        const h = await hold(
          tx,
          { doctorId: old.doctor_id, serviceId: old.service_id, ...b },
          a,
          old.source,
          old.id,
        )
        return book(
          tx,
          { ...h, patientId: old.patient_id, reason: old.reason, reminders: old.reminders },
          a,
          key,
        )
      },
    )
  }
  r(
    'POST',
    base + '/holds',
    'public',
    slot.extend({ website: z.literal('').optional() }),
    ({ tx, b }) => hold(tx, b, null),
  )
  r(
    'POST',
    base + '/appointments',
    'public',
    z.object({
      holdId: id,
      code: z
        .string()
        .regex(/^\d{6}$/)
        .optional(),
      holdSecret: label,
      reminders: z.boolean().default(true),
      patient: person,
      reason,
      website: z.literal('').optional(),
    }),
    async ({ tx, b, key }) => {
      await verification(tx, key, b)
      return book(tx, b, null, key)
    },
  )
  r('GET', link, 'public', null, ({ tx, p }) => manage(tx, p.token))
  r('POST', link + '/cancel', 'public', null, async ({ tx, p, key }) => {
    const row = await manage(tx, p.token)
    check(['booked', 'confirmed'].includes(row.status))
    await transition(tx, row.id, 'cancelled', null, undefined, key)
  })
  r(
    'POST',
    base + '/waitlist',
    'public',
    pair.extend({ patient: person, earliest: time, latest: time }),
    async ({ tx, b }) => {
      check(Date.parse(b.latest) > Date.parse(b.earliest))
      const { id } = await save(tx, 'waitlist_entries', {
        patient_id: await patient(tx, b.patient),
        doctor_id: b.doctorId,
        service_id: b.serviceId,
        earliest: b.earliest,
        latest: b.latest,
      })
      return { id }
    },
  )
  for (const accept of [true, false])
    r(
      accept ? 'POST' : 'GET',
      wait + (accept ? '/accept' : ''),
      'public',
      null,
      async ({ tx, p, key }) => {
        const w = await one<
          Appointment & {
            slug: string
            clinic: string
            doctor: string
            timezone: string
            offer_expires_at: Date
          }
        >(
          tx,
          sql`select w.patient_id,w.doctor_id,w.service_id,a.starts_at,w.offer_expires_at,c.slug,c.name clinic,c.timezone,d.display_name doctor from waitlist_entries w join clinics c on c.id=w.clinic_id join doctors d on d.id=w.doctor_id join appointments a on a.id=w.appointment_id where offer_token_hash=${hash(p.token)} and w.status='offered' and offer_expires_at>now() for update of w`,
        )
        check(w, 'EXPIRED', 410)
        const data = {
          doctorId: w.doctor_id,
          serviceId: w.service_id,
          startsAt: w.starts_at.toISOString(),
        }
        if (!accept)
          return {
            ...data,
            slug: w.slug,
            clinic: w.clinic,
            doctor: w.doctor,
            timezone: w.timezone,
            expiresAt: w.offer_expires_at,
          }
        await sql`update waitlist_entries set status='booked' where offer_token_hash=${hash(p.token)}`.execute(
          tx,
        )
        return book(tx, { ...(await hold(tx, data, null)), patientId: w.patient_id }, null, key)
      },
    )
  r(
    'POST',
    '/appointments',
    'calendar',
    slot.extend({
      source: z.enum(['reception', 'phone', 'walk_in']).default('reception'),
      patientId: id.optional(),
      patient: person.optional(),
      reason,
    }),
    async ({ tx, b, a, key }) => {
      check(b.patientId || b.patient)
      return book(tx, { ...b, ...(await hold(tx, b, a, b.source)) }, a, key)
    },
  )
  r(
    'GET',
    '/appointments',
    'calendar',
    page.extend({ date, doctorId: id.optional(), status: label.optional() }),
    ({ tx, a, b }) =>
      rows(
        tx,
        sql`select a.id,a.doctor_id,a.service_id,a.patient_id,p.full_name,p.phone_e164,a.reason,a.source,a.starts_at,a.ends_at,a.status from appointments a left join patients p on p.id=a.patient_id join doctors d on d.id=a.doctor_id join clinics c on c.id=a.clinic_id where (a.starts_at at time zone c.timezone)::date=${b.date} and (${a.role}<>'doctor' or d.user_id=${a.user_id}) and a.doctor_id=coalesce(${b.doctorId ?? null},a.doctor_id) and a.status=coalesce(${b.status ?? null},a.status) and a.id>coalesce(${b.cursor ?? null}::uuid,'00000000-0000-0000-0000-000000000000') order by a.id limit ${b.limit}`,
      ),
  )
  r(
    'PATCH',
    '/appointments/:id',
    'calendar',
    z.object({ reason: label }),
    async ({ tx, a, p, b }) => {
      const row = await one<{ doctor_id: string }>(
        tx,
        sql`select doctor_id from appointments where id=${p.id}`,
      )
      check(row)
      await own(tx, a, row.doctor_id)
      await save(tx, 'appointments', b, p.id)
    },
  )
  r(
    'POST',
    '/appointments/:id/transition',
    'calendar',
    z.object({
      to: z.enum(['confirmed', 'cancelled', 'no_show', 'arrived', 'in_visit', 'completed']),
      reason,
    }),
    async ({ tx, p, a, b, key }) => {
      await transition(tx, p.id, b.to, a, b.reason, key)
    },
  )
}

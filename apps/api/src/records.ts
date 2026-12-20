import { z } from 'zod'
import { sql, one, rows } from '../../../packages/db/index.ts'
import { id, label, check, date, time } from '../../../packages/shared/index.ts'
import { normalize, phone } from '../../../packages/core/patients/index.ts'
import { save } from '../../../packages/core/audit/index.ts'
import { clinical, visit } from '../../../packages/core/clinical/index.ts'
import { own } from '../../../packages/core/scheduling/index.ts'
import { page, type Register } from './container.ts'
export function records(r: Register) {
  const person = z.object({
    full_name: label,
    phone_e164: label,
    phone_alt: label.optional(),
    birth_date: date.optional(),
    sex: label.optional(),
    address: label.optional(),
    notes_admin: z.string().max(5000).optional(),
  })
  const fields = sql`id,full_name,phone_e164,phone_alt,birth_date::text birth_date,sex,address,notes_admin`
  r('GET', '/patients', 'staff', page.extend({ q: z.string().max(200).default('') }), ({ tx, b }) =>
    rows(
      tx,
      sql`select ${fields} from patients where deleted_at is null and (name_normalized like ${'%' + normalize(b.q) + '%'} or name_normalized % ${normalize(b.q)} or phone_e164 like ${b.q.replace(/^0/, '+20') + '%'}) and id>coalesce(${b.cursor ?? null}::uuid,'00000000-0000-0000-0000-000000000000') order by id limit ${b.limit}`,
    ),
  )
  r('GET', '/patients/:id', 'staff', null, async ({ tx, p }) => {
    const row = await one(
      tx,
      sql`select ${fields} from patients where id=${p.id} and deleted_at is null`,
    )
    check(row, 'NOT_FOUND', 404)
    return row
  })
  for (const create of [true, false])
    r(
      create ? 'POST' : 'PATCH',
      create ? '/patients' : '/patients/:id',
      'staff',
      create ? person : person.partial(),
      async ({ tx, p, b }) => {
        const row = await save(
          tx,
          'patients',
          {
            ...b,
            name_normalized: b.full_name && normalize(b.full_name),
            phone_e164: b.phone_e164 && phone(b.phone_e164),
            phone_alt: b.phone_alt && phone(b.phone_alt),
          },
          p.id,
        )
        return {
          id: row.id,
          possible_duplicates: await rows(
            tx,
            sql`select id,full_name,phone_e164 from patients where id<>${row.id} and deleted_at is null and (phone_e164=${row.phone_e164} or similarity(name_normalized,${row.name_normalized})>0.7) limit 10`,
          ),
        }
      },
    )
  r('GET', '/patients/:id/timeline', 'clinical', null, async ({ tx, p, a }) => {
    await clinical(tx, a, p.id)
    return rows(
      tx,
      sql`select id,started_at as at,'visit' kind from visits where patient_id=${p.id} and deleted_at is null union all select id,issued_at,'prescription' from prescriptions where patient_id=${p.id} and deleted_at is null union all select id,starts_at,'appointment' from appointments where patient_id=${p.id} order by at desc limit 100`,
    )
  })
  const history = z.object({
    allergies: z.string().max(4000),
    chronic_conditions: z.string().max(4000),
  })
  r('GET', '/patients/:id/history', 'clinical', null, async ({ tx, a, p }) => {
    await clinical(tx, a, p.id)
    const row = await one(
      tx,
      sql`select coalesce(allergies,'') allergies,coalesce(chronic_conditions,'') chronic_conditions from patients where id=${p.id} and deleted_at is null`,
    )
    check(row, 'NOT_FOUND', 404)
    return row
  })
  r('PATCH', '/patients/:id/history', 'clinical', history, async ({ tx, a, p, b }) => {
    await clinical(tx, a, p.id)
    check(
      await one(
        tx,
        sql`update patients set allergies=${b.allergies},chronic_conditions=${b.chronic_conditions} where id=${p.id} and deleted_at is null returning id`,
      ),
      'NOT_FOUND',
      404,
    )
  })
  const json = z.record(z.string(), z.unknown()),
    data = z
      .object({ vitals: json, diagnosis: z.string().max(20000), form_data: json, ended_at: time })
      .partial()
  r(
    'POST',
    '/visits',
    'clinical',
    data.extend({ patient_id: id, doctor_id: id, appointment_id: id.optional() }),
    async ({ tx, a, b }) => {
      await own(tx, a, b.doctor_id)
      await clinical(tx, a, b.patient_id)
      if (b.appointment_id)
        check(
          await one(
            tx,
            sql`select id from appointments where id=${b.appointment_id} and doctor_id=${b.doctor_id} and patient_id=${b.patient_id}`,
          ),
        )
      return save(tx, 'visits', b)
    },
  )
  r('GET', '/visits/:id', 'clinical', null, async ({ tx, a, p }) => ({
    ...(await visit(tx, a, p.id)),
    notes: await rows(
      tx,
      sql`select * from visit_notes where visit_id=${p.id} and deleted_at is null order by created_at`,
    ),
  }))
  r('PATCH', '/visits/:id', 'clinical', data, async ({ tx, a, b, p }) => {
    await visit(tx, a, p.id)
    return save(tx, 'visits', b, p.id)
  })
  r(
    'POST',
    '/visits/:id/notes',
    'clinical',
    z.object({ body: z.string().min(1).max(50000) }),
    async ({ tx, a, b, p }) => {
      await visit(tx, a, p.id)
      return save(tx, 'visit_notes', {
        visit_id: p.id,
        author_user_id: a.support ? null : a.user_id,
        body: b.body,
        locked_at: new Date(),
      })
    },
  )
  r(
    'POST',
    '/prescriptions',
    'clinical',
    z.object({
      visit_id: id,
      notes: label.optional(),
      items: z
        .array(
          z.object({
            medication_name: label,
            dose: label,
            frequency: label,
            duration: label,
            instructions: label.optional(),
          }),
        )
        .min(1)
        .max(100),
    }),
    async ({ tx, a, b }) => {
      const v = await visit(tx, a, b.visit_id)
      await own(tx, a, v.doctor_id)
      const rx = await save(tx, 'prescriptions', {
        visit_id: v.id,
        patient_id: v.patient_id,
        doctor_id: v.doctor_id,
        notes: b.notes,
      })
      for (const i of b.items)
        await save(tx, 'prescription_items', { ...i, prescription_id: rx.id })
      return rx
    },
  )
  r('GET', '/prescriptions/:id', 'clinical', null, async ({ tx, a, p }) => {
    const rx = await one<{ patient_id: string }>(
      tx,
      sql`select * from prescriptions where id=${p.id} and deleted_at is null`,
    )
    check(rx, 'NOT_FOUND', 404)
    await clinical(tx, a, rx.patient_id)
    return {
      ...rx,
      items: await rows(tx, sql`select * from prescription_items where prescription_id=${p.id}`),
    }
  })
}
